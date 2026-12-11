"""The accounts-payable work itself, shared by the durable agent and the naive twin.

The two agents run the same steps. What differs is how they survive a crash:
- durable (Diagrid): each step is a workflow activity, so its result is checkpointed and a
  restart resumes after the last finished step. Side effects carry a stable idempotency key
  derived from the workflow instance id, and graph writes use MERGE, so the one step that can
  re-run (the one in flight when the process died) is safe to repeat.
- naive: a plain loop with progress in memory. A restart begins again at step 1 and repeats
  every side effect, with no idempotency keys.
"""

from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass
from typing import Any

import httpx

from . import llm
from .config import BANK_URL, INVOICES_DIR
from .graph import TOOLS, GraphStore, run_tool

_http = httpx.Client(timeout=15)


@dataclass
class AgentCtx:
    agent: str  # "durable" | "naive"
    run_id: str
    store: GraphStore
    traceparent: str | None = None  # Nasiko flow, when the run was dispatched through Nasiko

    @property
    def idempotent(self) -> bool:
        return self.agent == "durable"


# ------------------------------------------------------------------ 1. receive the invoice

def ingest(ctx: AgentCtx, invoice_id: str) -> dict:
    text = (INVOICES_DIR / f"{invoice_id}.txt").read_text()
    ctx.store.query(
        """MERGE (i:Invoice {id: $id})
           SET i.status = 'received', i.run_id = $run, i.received_at = $at
           MERGE (r:Run {id: $run}) SET r.agent = $agent
           MERGE (r)-[:PROCESSES]->(i)""",
        id=invoice_id, run=ctx.run_id, at=time.time(), agent=ctx.agent,
    )
    return {"invoice_id": invoice_id, "text": text, "chars": len(text)}


# ------------------------------------------------------------------ 2. read it (LLM)

EXTRACT_SYSTEM = (
    "You are an accounts-payable clerk. Extract the invoice into a JSON object with exactly these keys: "
    "invoice_number, vendor_name, vendor_email, po_number, receipt_number, bank_account, currency, "
    "total (number), due_date, line_items (list of {description, qty (number), unit_price (number), "
    "amount (number)}). Copy identifiers exactly as written. Reply with the JSON object only."
)


def _num(v: Any) -> float:
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return float(re.sub(r"[^0-9.\-]", "", str(v)))
    except ValueError:
        return 0.0


def extract(ctx: AgentCtx, invoice_id: str, text: str) -> dict:
    r = llm.chat([{"role": "system", "content": EXTRACT_SYSTEM}, {"role": "user", "content": text}],
                 json_mode=True, max_tokens=1200, traceparent=ctx.traceparent)
    fields = json.loads(r["message"]["content"] or "{}")
    fields["total"] = _num(fields.get("total"))
    for li in fields.get("line_items") or []:
        for k in ("qty", "unit_price", "amount"):
            li[k] = _num(li.get(k))
    ctx.store.query(
        """MATCH (i:Invoice {id: $id})
           SET i.number = $f.invoice_number, i.vendor_name = $f.vendor_name, i.amount = $f.total,
               i.currency = $f.currency, i.po = $f.po_number, i.bank_account = $f.bank_account,
               i.status = 'extracted'""",
        id=invoice_id, f=fields,
    )
    return {"fields": fields, "tokens": r["tokens"], "cost_usd": r["cost_usd"], "via": r["via"]}


# ------------------------------------------------------------------ 3. three-way match

def match(ctx: AgentCtx, invoice_id: str, fields: dict) -> dict:
    found = ctx.store.query(
        """MATCH (po:PurchaseOrder {id: $po})-[:FOR_VENDOR]->(v:Vendor)
           OPTIONAL MATCH (gr:GoodsReceipt)-[:RECEIVES]->(po)
           OPTIONAL MATCH (v)-[:PAYS_TO]->(b:BankAccount)
           RETURN po.amount AS po_amount, po.qty AS po_qty, v.id AS vendor_id, v.name AS vendor,
                  gr.id AS receipt, gr.qty AS received, collect(b.id) AS accounts""",
        po=fields.get("po_number") or "",
    )
    if not found:
        return {"ok": False, "checks": [{"label": "Purchase order exists", "ok": False}], "vendor_id": None}
    f = found[0]
    qty = sum(_num(li.get("qty")) for li in fields.get("line_items") or [])
    checks = [
        {"label": f"PO {fields.get('po_number')} is for this vendor",
         "ok": (fields.get("vendor_name") or "").lower() == (f["vendor"] or "").lower()},
        {"label": f"Amount matches PO (${f['po_amount']:,.2f})", "ok": abs(fields["total"] - f["po_amount"]) < 0.01},
        {"label": f"Goods received ({f['received']} of {f['po_qty']})", "ok": f["received"] == f["po_qty"] == qty},
        {"label": "Bank account matches vendor master", "ok": fields.get("bank_account") in (f["accounts"] or [])},
    ]
    ctx.store.query(
        """MATCH (i:Invoice {id: $id}), (po:PurchaseOrder {id: $po})-[:FOR_VENDOR]->(v:Vendor)
           MERGE (i)-[:BILLS]->(po) SET i.status = 'matched'""",
        id=invoice_id, po=fields.get("po_number"),
    )
    return {"ok": all(c["ok"] for c in checks), "checks": checks, "vendor_id": f["vendor_id"],
            "po_vendor": f["vendor"], "accounts_on_file": f["accounts"]}


# ------------------------------------------------------------------ 4. fraud check: an LLM agent with graph tools

FRAUD_SYSTEM = (
    "You are the fraud analyst for the accounts-payable team at Capybara Hot Springs Resort. "
    "Before any invoice is paid you investigate it with the graph tools: look up the vendor profile "
    "(including look-alike vendors), check who else is paid into the invoice's bank account, and list the "
    "invoices already billed against the same purchase order. Call the tools you need, then reply with "
    "ONLY a JSON object: {\"risk_score\": 0-100, \"level\": \"low\"|\"medium\"|\"high\", "
    "\"findings\": [short factual strings], \"recommendation\": \"pay\"|\"hold\"|\"reject\"}."
)


def investigation_messages(invoice_id: str, fields: dict, match_result: dict) -> list[dict]:
    brief = {
        "invoice": invoice_id,
        "vendor_name": fields.get("vendor_name"),
        "po_number": fields.get("po_number"),
        "bank_account": fields.get("bank_account"),
        "total": fields.get("total"),
        "three_way_match": match_result.get("checks"),
    }
    return [{"role": "system", "content": FRAUD_SYSTEM},
            {"role": "user", "content": "Investigate this invoice before payment:\n" + json.dumps(brief, indent=2)}]


def llm_turn(messages: list[dict], traceparent: str | None = None) -> dict:
    return llm.chat(messages, tools=TOOLS, max_tokens=900, traceparent=traceparent)


def tool_call(ctx: AgentCtx, name: str, arguments: str) -> dict:
    try:
        args = json.loads(arguments or "{}")
    except json.JSONDecodeError:
        args = {}
    result = run_tool(ctx.store, name, args)
    return {"name": name, "args": args, "content": json.dumps(result, default=str)}


def parse_risk(text: str) -> dict:
    m = re.search(r"\{.*\}", text or "", re.S)
    try:
        risk = json.loads(m.group(0)) if m else {}
    except json.JSONDecodeError:
        risk = {}
    score = int(_num(risk.get("risk_score", 50)))
    level = risk.get("level") or ("high" if score >= 70 else "medium" if score >= 35 else "low")
    return {"score": score, "level": level, "findings": [str(x) for x in risk.get("findings") or []][:6],
            "recommendation": risk.get("recommendation") or ("reject" if level == "high" else "pay")}


def record_risk(ctx: AgentCtx, invoice_id: str, risk: dict) -> dict:
    ctx.store.query(
        """MATCH (i:Invoice {id: $id})
           SET i.risk_score = $r.score, i.risk_level = $r.level, i.status = 'investigated'
           WITH i
           UNWIND range(0, size($r.findings) - 1) AS n
           MERGE (f:Finding {id: $id + ':' + toString(n)})
           SET f.text = $r.findings[n]
           MERGE (i)-[:HAS_FINDING]->(f)""",
        id=invoice_id, r=risk,
    )
    return risk


# ------------------------------------------------------------------ 5. human approval (recorded in the graph)

def record_decision(ctx: AgentCtx, invoice_id: str, approved: bool, by: str) -> dict:
    ctx.store.query(
        """MATCH (i:Invoice {id: $id})
           MERGE (d:Decision {id: $id + ':approval'})
           SET d.approved = $ok, d.by = $by, d.at = $at
           MERGE (i)-[:DECIDED_BY]->(d)
           SET i.status = CASE WHEN $ok THEN 'approved' ELSE 'rejected' END""",
        id=invoice_id, ok=approved, by=by, at=time.time(),
    )
    return {"approved": approved, "by": by}


# ------------------------------------------------------------------ 6. pay (the step that must never happen twice)

def pay(ctx: AgentCtx, invoice_id: str, fields: dict) -> dict:
    headers = {"Idempotency-Key": f"{ctx.run_id}:pay:{invoice_id}"} if ctx.idempotent else {}
    resp = _http.post(f"{BANK_URL}/v1/payments", headers=headers, json={
        "source": ctx.agent, "run": ctx.run_id, "invoice": invoice_id, "vendor": fields.get("vendor_name"),
        "account": fields.get("bank_account"), "amount": fields.get("total"),
        "currency": fields.get("currency") or "USD", "memo": f"{invoice_id} / {fields.get('po_number')}",
    })
    resp.raise_for_status()
    p = resp.json()
    ctx.store.query(
        """MATCH (i:Invoice {id: $id})
           MERGE (p:Payment {id: $pid})
           SET p.amount = $amount, p.idempotency_key = $key, p.at = $at
           MERGE (i)-[:PAID_BY]->(p)
           SET i.status = 'paid'""",
        id=invoice_id, pid=p["id"], amount=p["amount"], key=headers.get("Idempotency-Key"), at=time.time(),
    )
    return {"id": p["id"], "amount": p["amount"], "replayed": bool(p.get("idempotent_replayed")),
            "idempotency_key": headers.get("Idempotency-Key")}


# ------------------------------------------------------------------ 7. post to the ledger

def ledger(ctx: AgentCtx, invoice_id: str, payment: dict) -> dict:
    # Durable: MERGE on a key from the run, so a repeated step can't double-post.
    # Naive: CREATE, like most hand-rolled code: a re-run posts again.
    verb = "MERGE (e:LedgerEntry {id: $eid})" if ctx.idempotent else "CREATE (e:LedgerEntry {id: $eid})"
    ctx.store.query(
        f"""MATCH (i:Invoice {{id: $id}})
            {verb}
            SET e.debit_account = 'Accounts Payable', e.credit_account = 'Cash',
                e.debit = $amount, e.credit = $amount, e.payment = $pid, e.at = $at
            MERGE (i)-[:POSTED_AS]->(e)""",
        id=invoice_id, eid=f"{ctx.run_id}:{invoice_id}:ledger", amount=payment["amount"], pid=payment["id"],
        at=time.time(),
    )
    return {"entry": f"Dr Accounts Payable / Cr Cash ${payment['amount']:,.2f}"}


# ------------------------------------------------------------------ 8. remittance email

def remit(ctx: AgentCtx, invoice_id: str, fields: dict, payment: dict) -> dict:
    headers = {"Idempotency-Key": f"{ctx.run_id}:remit:{invoice_id}"} if ctx.idempotent else {}
    resp = _http.post(f"{BANK_URL}/v1/emails", headers=headers, json={
        "source": ctx.agent, "run": ctx.run_id, "recipient": fields.get("vendor_email") or "ap@vendor.example",
        "subject": f"Remittance advice: {invoice_id} paid (${payment['amount']:,.2f})",
        "body": f"Payment {payment['id']} for {invoice_id} has been sent.",
    })
    resp.raise_for_status()
    return {"email": resp.json().get("id"), "replayed": bool(resp.json().get("idempotent_replayed"))}


# ------------------------------------------------------------------ 9. verify

def verify(ctx: AgentCtx, invoice_id: str) -> dict:
    q = {"source": ctx.agent, "invoice": invoice_id, "run": ctx.run_id}
    pays = _http.get(f"{BANK_URL}/v1/payments", params=q).json()
    emails = _http.get(f"{BANK_URL}/v1/emails", params={"source": ctx.agent, "run": ctx.run_id}).json()["emails"]
    led = ctx.store.query(
        """MATCH (:Invoice {id: $id})-[:POSTED_AS]->(e:LedgerEntry) WHERE e.id STARTS WITH $run
           RETURN count(e) AS n, sum(e.debit) AS debit, sum(e.credit) AS credit""",
        id=invoice_id, run=ctx.run_id,
    )[0]
    n_pay = len(pays["payments"])
    checks = [
        {"label": f"Exactly one payment for {invoice_id}", "ok": n_pay == 1},
        {"label": "Ledger balances (debits = credits)", "ok": (led["debit"] or 0) == (led["credit"] or 0) and led["n"] == 1},
        {"label": "Ledger cash = money actually sent", "ok": abs((led["credit"] or 0) - pays["total_paid"]) < 0.01},
        {"label": "One remittance email", "ok": len([e for e in emails if invoice_id in e["subject"]]) == 1},
    ]
    ctx.store.query("MATCH (i:Invoice {id: $id}) SET i.verified = $ok", id=invoice_id,
                    ok=all(c["ok"] for c in checks))
    return {"checks": checks, "payments": n_pay, "bank_requests": pays["requests"], "total_paid": pays["total_paid"]}
