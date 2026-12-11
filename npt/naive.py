"""The naive twin: the same agent and the same steps, run the way most agents are written today.

Progress lives in memory, and the job is marked done only at the end, so a crash re-delivers it
from step 1, just as a queue redelivers an unacknowledged message. Every side effect then
happens again, without idempotency keys: the vendor is paid twice and LLM tokens are spent twice.
"""

from __future__ import annotations

import json
import os
import time

import httpx

from . import events, steps
from .config import CONTROL_URL, DANGER_ZONE_SECONDS, NAIVE_GRAPH_DIR, NAIVE_QUEUE, STEP_DELAY
from .graph import GraphStore

AGENT = "naive"
_http = httpx.Client(timeout=5)


def load_jobs() -> list[dict]:
    try:
        return json.loads(NAIVE_QUEUE.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return []


def save_jobs(jobs: list[dict]) -> None:
    tmp = NAIVE_QUEUE.with_suffix(".tmp")
    tmp.write_text(json.dumps(jobs))
    tmp.replace(NAIVE_QUEUE)


def wait_for_approval(run_id: str) -> dict:
    while True:
        try:
            d = _http.get(f"{CONTROL_URL}/internal/approval", params={"run_id": run_id}).json()
            if d.get("decided"):
                return d
        except Exception:
            pass
        time.sleep(0.5)


def process(job: dict, store: GraphStore) -> None:
    run, invoice = job["run_id"], job["invoice_id"]
    ctx = steps.AgentCtx(AGENT, run, store)

    def start(key: str, detail: str) -> None:
        events.step(AGENT, run, key, "running", detail, pid=os.getpid())
        time.sleep(STEP_DELAY)

    def done(key: str, detail: str, **data) -> None:
        events.step(AGENT, run, key, "done", detail, pid=os.getpid(), **data)

    start("ingest", f"Reading {invoice}")
    doc = steps.ingest(ctx, invoice)
    done("ingest", f"{invoice} received")

    start("extract", "LLM is reading the invoice")
    ex = steps.extract(ctx, invoice, doc["text"])
    fields = ex["fields"]
    events.emit(AGENT, "llm", f"extract: {ex['tokens']} tokens", run_id=run, step="extract",
                tokens=ex["tokens"], cost_usd=ex["cost_usd"])
    done("extract", f"{fields.get('vendor_name')} · {fields.get('total'):,.2f}", tokens=ex["tokens"], cost_usd=ex["cost_usd"])

    start("match", "Matching invoice ↔ PO ↔ receipt")
    m = steps.match(ctx, invoice, fields)
    done("match", f"{sum(c['ok'] for c in m['checks'])}/{len(m['checks'])} checks passed")

    start("investigate", "Fraud analyst agent is investigating the graph")
    messages = steps.investigation_messages(invoice, fields, m)
    for turn in range(6):
        t = steps.llm_turn(messages)
        events.emit(AGENT, "llm", f"fraud check turn {turn + 1} ({t['tokens']} tokens)", run_id=run,
                    step="investigate", tokens=t["tokens"], cost_usd=t["cost_usd"])
        messages.append(t["message"])
        if not t["tool_calls"]:
            break
        for tc in t["tool_calls"]:
            res = steps.tool_call(ctx, tc["name"], tc["arguments"])
            messages.append({"role": "tool", "tool_call_id": tc["id"], "content": res["content"]})
    risk = steps.record_risk(ctx, invoice, steps.parse_risk(messages[-1].get("content") or ""))
    done("investigate", f"Risk {risk['score']}/100 ({risk['level']})")

    events.step(AGENT, run, "approve", "waiting", "Waiting for approval", pid=os.getpid())
    decision = wait_for_approval(run)
    steps.record_decision(ctx, invoice, bool(decision.get("approved")), decision.get("by", "reviewer"))
    done("approve", ("Approved" if decision.get("approved") else "Rejected") + f" by {decision.get('by')}")
    if not decision.get("approved"):
        return

    start("pay", f"Sending ${fields['total']:,.2f} to {fields['vendor_name']}")
    p = steps.pay(ctx, invoice, fields)
    events.emit(AGENT, "bank", f"Capybank paid {p['id']} (${p['amount']:,.2f}) – no idempotency key", run_id=run, step="pay")
    time.sleep(DANGER_ZONE_SECONDS)  # same post-payment work as the durable agent
    done("pay", f"{p['id']} · ${p['amount']:,.2f}")

    start("ledger", "Posting the journal entry")
    led = steps.ledger(ctx, invoice, p)
    done("ledger", led["entry"])

    start("remit", "Emailing remittance advice")
    r = steps.remit(ctx, invoice, fields, p)
    done("remit", f"{r['email']} sent")

    start("verify", "Checking the bank, the ledger and the outbox")
    v = steps.verify(ctx, invoice)
    ok = all(c["ok"] for c in v["checks"])
    done("verify", "All checks passed" if ok else f"CHECKS FAILED: {v['payments']} payments for {invoice}", verify=v)


def main() -> None:
    store = GraphStore(NAIVE_GRAPH_DIR)
    first = True
    while True:
        jobs = load_jobs()
        pending = [j for j in jobs if j.get("status") == "pending"]
        if pending:
            job = pending[0]
            if first and job.get("attempts", 0) > 0:
                events.emit(AGENT, "restart", f"worker pid {os.getpid()} picked up {job['run_id']} again – "
                            "no saved progress, starting over at step 1", pid=os.getpid())
            job["attempts"] = job.get("attempts", 0) + 1
            save_jobs(jobs)
            first = False
            try:
                process(job, store)
                job["status"] = "done"
            except Exception as e:  # a failed run is just marked failed in the demo
                events.emit(AGENT, "info", f"run failed: {e}")
                job["status"] = "failed"
            jobs = load_jobs()
            for j in jobs:
                if j["run_id"] == job["run_id"]:
                    j.update(status=job["status"], attempts=job["attempts"])
            save_jobs(jobs)
        first = False
        time.sleep(0.5)


if __name__ == "__main__":
    main()
