"""The durable agent: one Diagrid (Dapr) workflow per invoice.

Every step is a workflow activity. Diagrid records each activity's result in the workflow's
event-sourced history before the next step starts. After a crash, the restarted worker replays
the history: finished steps return their recorded results instantly (no LLM call, no payment),
and only the step that was in flight runs again. The fraud check is an LLM tool loop in which
every model turn and every tool call is its own activity, so a crash mid-investigation loses
at most one turn.
"""

from __future__ import annotations

import json
import os
import time
from datetime import timedelta

import dapr.ext.workflow as wf

from . import events, steps
from .config import APPROVAL_EVENT, DANGER_ZONE_SECONDS, STEP_DELAY, WORKFLOW_NAME
from .graph import GraphStore

AGENT = "durable"
STORE: GraphStore | None = None  # set by the worker at startup

RETRY = wf.RetryPolicy(first_retry_interval=timedelta(seconds=1), max_number_of_attempts=5,
                       backoff_coefficient=2.0, max_retry_interval=timedelta(seconds=10))

# Steps that completed in THIS process. After a restart this is empty, so steps the orchestrator
# replays from Diagrid history are announced once as "restored" (not re-executed).
_done_here: set[tuple[str, str]] = set()
_announced: set[tuple[str, str]] = set()


def _ctx(run_id: str, inp: dict | None = None) -> steps.AgentCtx:
    assert STORE is not None, "worker did not open the graph store"
    return steps.AgentCtx(AGENT, run_id, STORE, (inp or {}).get("traceparent"))


def _start(run_id: str, key: str, detail: str = "") -> float:
    events.step(AGENT, run_id, key, "running", detail, pid=os.getpid())
    time.sleep(STEP_DELAY)
    return time.time()


def _done(run_id: str, key: str, detail: str, **data) -> None:
    _done_here.add((run_id, key))
    events.step(AGENT, run_id, key, "done", detail, pid=os.getpid(), **data)


def _restored(ctx: wf.DaprWorkflowContext, key: str, detail: str) -> None:
    """Called in the orchestrator after each step: flags steps served from history after a restart."""
    k = (ctx.instance_id, key)
    if ctx.is_replaying and k not in _done_here and k not in _announced:
        _announced.add(k)
        events.step(AGENT, ctx.instance_id, key, "restored", detail, pid=os.getpid())


# ------------------------------------------------------------------ activities

def act_ingest(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    _start(run, "ingest", f"Reading {inp['invoice_id']} from the AP inbox")
    out = steps.ingest(_ctx(run), inp["invoice_id"])
    _done(run, "ingest", f"{inp['invoice_id']} received ({out['chars']} chars)")
    return out


def act_extract(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    _start(run, "extract", "LLM is reading the invoice")
    out = steps.extract(_ctx(run, inp), inp["invoice_id"], inp["text"])
    f = out["fields"]
    events.emit(AGENT, "llm", f"extract: {out['tokens']} tokens via {out['via']}", run_id=run, step="extract",
                tokens=out["tokens"], cost_usd=out["cost_usd"])
    _done(run, "extract", f"{f.get('vendor_name')} · {f.get('currency')} {f.get('total'):,.2f} · {f.get('po_number')}",
          tokens=out["tokens"], cost_usd=out["cost_usd"], fields=f)
    return out


def act_match(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    _start(run, "match", "Matching invoice ↔ purchase order ↔ goods receipt")
    out = steps.match(_ctx(run), inp["invoice_id"], inp["fields"])
    passed = sum(c["ok"] for c in out["checks"])
    _done(run, "match", f"{passed}/{len(out['checks'])} checks passed", checks=out["checks"])
    return out


def act_llm_turn(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    if inp["turn"] == 0:
        _start(run, "investigate", "Fraud analyst agent is investigating the graph")
    out = steps.llm_turn(inp["messages"], inp.get("traceparent"))
    names = ", ".join(t["name"] for t in out["tool_calls"]) or "final answer"
    events.emit(AGENT, "llm", f"fraud check turn {inp['turn'] + 1}: {names} ({out['tokens']} tokens via {out['via']})",
                run_id=run, step="investigate", tokens=out["tokens"], cost_usd=out["cost_usd"])
    return out


def act_graph_tool(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    out = steps.tool_call(_ctx(run), inp["name"], inp["arguments"])
    events.emit(AGENT, "info", f"graph tool {inp['name']}({json.dumps(out['args'])})", run_id=run,
                step="investigate")
    time.sleep(STEP_DELAY / 3)
    return out


def act_record_risk(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    risk = steps.record_risk(_ctx(run), inp["invoice_id"], steps.parse_risk(inp["final"]))
    _done(run, "investigate", f"Risk {risk['score']}/100 ({risk['level']}) → {risk['recommendation']}", risk=risk)
    return risk


def act_request_approval(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    events.step(AGENT, run, "approve", "waiting",
                f"Waiting for a human to approve ${inp['amount']:,.2f} to {inp['vendor']}", pid=os.getpid())
    return {"requested_at": time.time()}


def act_record_decision(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    out = steps.record_decision(_ctx(run), inp["invoice_id"], inp["approved"], inp["by"])
    _done(run, "approve", ("Approved" if inp["approved"] else "Rejected") + f" by {inp['by']}")
    return out


def act_pay(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    _start(run, "pay", f"Sending ${inp['fields']['total']:,.2f} to {inp['fields']['vendor_name']}")
    out = steps.pay(_ctx(run), inp["invoice_id"], inp["fields"])
    if out["replayed"]:
        events.emit(AGENT, "bank", f"Capybank recognised Idempotency-Key {out['idempotency_key']}: "
                    f"returned {out['id']} instead of paying again", run_id=run, step="pay")
    else:
        events.emit(AGENT, "bank", f"Capybank paid {out['id']} (${out['amount']:,.2f})", run_id=run, step="pay")
    if not out["replayed"]:
        # The danger zone: money has left the bank, but Diagrid has not checkpointed this activity yet.
        # A crash right now is the worst case. The retried activity reuses the same idempotency key.
        events.emit(AGENT, "danger", "Payment sent to bank – checkpoint not saved yet. Bonk now!", run_id=run,
                    step="pay", active=True)
        time.sleep(DANGER_ZONE_SECONDS)
        events.emit(AGENT, "danger", "", run_id=run, step="pay", active=False)
    _done(run, "pay", f"{out['id']} · ${out['amount']:,.2f}" + (" (deduplicated retry)" if out["replayed"] else ""),
          payment=out)
    return out


def act_ledger(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    _start(run, "ledger", "Posting the journal entry to the graph ledger")
    out = steps.ledger(_ctx(run), inp["invoice_id"], inp["payment"])
    _done(run, "ledger", out["entry"])
    return out


def act_remit(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    _start(run, "remit", "Emailing remittance advice to the vendor")
    out = steps.remit(_ctx(run), inp["invoice_id"], inp["fields"], inp["payment"])
    _done(run, "remit", f"{out['email']} sent" + (" (deduplicated retry)" if out["replayed"] else ""))
    return out


def act_verify(ctx: wf.WorkflowActivityContext, inp: dict) -> dict:
    run = ctx.workflow_id
    _start(run, "verify", "Checking the bank, the ledger and the outbox")
    out = steps.verify(_ctx(run), inp["invoice_id"])
    ok = all(c["ok"] for c in out["checks"])
    _done(run, "verify", ("All checks passed: paid exactly once" if ok else "CHECKS FAILED"), verify=out)
    events.emit(AGENT, "verify", "verified" if ok else "verify failed", run_id=run, verify=out)
    return out


ACTIVITIES = [act_ingest, act_extract, act_match, act_llm_turn, act_graph_tool, act_record_risk,
              act_request_approval, act_record_decision, act_pay, act_ledger, act_remit, act_verify]


# ------------------------------------------------------------------ the workflow (orchestrator)

def ap_invoice_workflow(ctx: wf.DaprWorkflowContext, inp: dict):
    invoice, tp = inp["invoice_id"], inp.get("traceparent")
    call = lambda act, data: ctx.call_activity(  # noqa: E731
        act, input={"invoice_id": invoice, "traceparent": tp, **data}, retry_policy=RETRY)

    doc = yield call(act_ingest, {})
    _restored(ctx, "ingest", f"{invoice} received")

    ex = yield call(act_extract, {"text": doc["text"]})
    fields = ex["fields"]
    _restored(ctx, "extract", f"{fields.get('vendor_name')} · {fields.get('total'):,.2f} · 0 new tokens")

    m = yield call(act_match, {"fields": fields})
    _restored(ctx, "match", f"{sum(c['ok'] for c in m['checks'])}/{len(m['checks'])} checks passed")

    messages = steps.investigation_messages(invoice, fields, m)
    for turn in range(6):
        t = yield call(act_llm_turn, {"messages": messages, "turn": turn})
        messages.append(t["message"])
        if not t["tool_calls"]:
            break
        for tc in t["tool_calls"]:
            res = yield call(act_graph_tool, {"name": tc["name"], "arguments": tc["arguments"]})
            messages.append({"role": "tool", "tool_call_id": tc["id"], "content": res["content"]})
    risk = yield call(act_record_risk, {"final": messages[-1].get("content") or ""})
    _restored(ctx, "investigate", f"Risk {risk['score']}/100 ({risk['level']}) · 0 new tokens")

    yield call(act_request_approval, {"amount": fields.get("total"), "vendor": fields.get("vendor_name")})
    decision = yield ctx.wait_for_external_event(APPROVAL_EVENT)
    decision = decision if isinstance(decision, dict) else {}
    approved = bool(decision.get("approved", True))
    yield call(act_record_decision, {"approved": approved, "by": decision.get("by", "reviewer")})
    _restored(ctx, "approve", ("Approved" if approved else "Rejected") + f" by {decision.get('by', 'reviewer')}")
    if not approved:
        return {"status": "rejected", "invoice": invoice, "risk": risk}

    payment = yield call(act_pay, {"fields": fields})
    _restored(ctx, "pay", f"{payment['id']} · ${payment['amount']:,.2f}")

    yield call(act_ledger, {"payment": payment})
    _restored(ctx, "ledger", "journal entry posted")

    yield call(act_remit, {"fields": fields, "payment": payment})
    _restored(ctx, "remit", "remittance sent")

    result = yield call(act_verify, {})
    return {"status": "paid", "invoice": invoice, "payment": payment, "risk": risk, "verify": result}


def register(rt: wf.WorkflowRuntime) -> None:
    rt.register_workflow(ap_invoice_workflow, name=WORKFLOW_NAME)
    for act in ACTIVITIES:
        rt.register_activity(act, name=act.__name__)
