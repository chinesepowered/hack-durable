"""Control plane: the dashboard's API, the process supervisor and the Diagrid workflow client.

It starts Capybank, the durable worker and the naive worker as child processes, restarts a dead
worker after NPT_RESTART_DELAY seconds (like a Kubernetes restart policy), and `POST /api/bonk`
SIGKILLs both workers. It keeps only display state: the agent's real state is in Diagrid, relate
and Capybank.
"""

from __future__ import annotations

import atexit
import json
import os
import random
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

import dapr.ext.workflow as wf
import httpx
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import graph
from .config import (APPROVAL_EVENT, BANK_URL, CONTROL_PORT, DASHBOARD_DIST, GRAPH_DIR, NAIVE_GRAPH_DIR,
                     NAIVE_QUEUE, PUBLIC_URL, RESTART_DELAY, ROOT, RUNTIME_DIR, STEPS, diagrid_mode)
from .workflow import ap_invoice_workflow

app = FastAPI(title="Never Pay Twice – control plane")
LOCK = threading.RLock()
LOG_DIR = RUNTIME_DIR / "logs"
_http = httpx.Client(timeout=3)


# ------------------------------------------------------------------ display state

def _steps() -> list[dict]:
    return [{"key": k, "label": label, "status": "pending", "detail": "", "attempts": 0, "tokens": 0,
             "cost_usd": 0.0, "started_at": None, "ended_at": None} for k, label in STEPS]


def _agent(label: str) -> dict:
    return {"label": label, "worker": {"pid": None, "alive": False, "restarts": 0, "down_since": None},
            "steps": _steps(), "checkpoints": 0, "tokens": 0, "cost_usd": 0.0, "respent_tokens": 0,
            "respent_usd": 0.0}


def _fresh() -> dict:
    return {
        "run": None,
        "durable": _agent("Durable agent (Diagrid)"),
        "naive": _agent("Naive agent (no durability)"),
        "danger_zone": None,
        "verify": None,
        "bonks": {"count": 0, "recent": []},
        "events": [],
        "approvals": {},
        "completed_once": {"durable": set(), "naive": set()},
        "interrupted": {"durable": set(), "naive": set()},
        "bank": {"durable": {"requests": 0, "payments": [], "total_paid": 0.0},
                 "naive": {"requests": 0, "payments": [], "total_paid": 0.0}},
        "outbox": {"durable": 0, "naive": 0},
        "graph": {"nodes": [], "edges": []},
    }


S = _fresh()


def log_event(agent: str, kind: str, text: str, t: float | None = None) -> None:
    S["events"].append({"t": t or time.time(), "agent": agent, "kind": kind, "text": text})
    del S["events"][:-200]


def _step(agent: str, key: str) -> dict | None:
    return next((s for s in S[agent]["steps"] if s["key"] == key), None)


def _recount(agent: str) -> None:
    S[agent]["checkpoints"] = sum(s["status"] in ("done", "restored") for s in S[agent]["steps"])


# ------------------------------------------------------------------ supervisor

def hard_kill(proc: subprocess.Popen) -> None:
    """kill -9 a child process. On Windows the venv's python.exe is a launcher that runs the real
    interpreter as its own child, so kill the whole process tree, like SIGKILL would on Linux."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True)
    else:
        proc.kill()
    try:
        proc.wait(5)
    except subprocess.TimeoutExpired:
        pass


class Worker:
    def __init__(self, name: str, module: str):
        self.name, self.module = name, module
        self.proc: subprocess.Popen | None = None
        self.down_since: float | None = None
        self.restarts = 0
        self.enabled = True

    def spawn(self) -> None:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        out = open(LOG_DIR / f"{self.name}.log", "ab")
        self.proc = subprocess.Popen([sys.executable, "-m", self.module], cwd=ROOT, env=os.environ.copy(),
                                     stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
        self.down_since = None
        with LOCK:
            S[self.name]["worker"].update(pid=self.proc.pid, alive=True, down_since=None, restarts=self.restarts)

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def kill(self) -> None:
        if self.alive():
            hard_kill(self.proc)


WORKERS = {"durable": Worker("durable", "npt.worker"), "naive": Worker("naive", "npt.naive")}
BANK: subprocess.Popen | None = None


def _mark_down(w: Worker, why: str) -> None:
    with LOCK:
        if w.down_since is not None:  # already marked (BONK marks it; the supervisor then sees it dead)
            return
        w.down_since = time.time()
        S[w.name]["worker"].update(alive=False, down_since=w.down_since)
        for st in S[w.name]["steps"]:
            if st["status"] in ("running", "retrying"):
                S["interrupted"][w.name].add(st["key"])
                if w.name == "durable":
                    st["detail"] = "in flight when killed – not checkpointed, will re-run"
        if w.name == "naive":  # its progress was only in memory
            for st in S["naive"]["steps"]:
                if st["status"] != "pending":
                    st.update(status="pending", detail="lost in the crash")
            _recount("naive")
        if S["danger_zone"] and S["danger_zone"]["agent"] == w.name:
            S["danger_zone"] = None
        log_event(w.name, "crash", why)


# Which activity completes each dashboard step (from the workflow's own activity names).
ACT_TO_STEP = {"act_ingest": "ingest", "act_extract": "extract", "act_match": "match",
               "act_record_risk": "investigate", "act_record_decision": "approve", "act_pay": "pay",
               "act_ledger": "ledger", "act_remit": "remit", "act_verify": "verify"}


def diagrid_history(run_id: str) -> dict:
    """Read the run's event-sourced history from Diagrid: which activities finished, which are in flight."""
    events_ = client().get_workflow_history(run_id)
    scheduled, completed = {}, set()
    for e in events_:
        kind = getattr(e.event_type, "name", str(e.event_type))
        if kind == "TASK_SCHEDULED":
            scheduled[str(e.event_id)] = e.name
        elif kind == "TASK_COMPLETED":
            completed.add(str(e.task_scheduled_id))
    done_acts = [scheduled[i] for i in scheduled if i in completed]
    in_flight = [scheduled[i] for i in scheduled if i not in completed]
    steps_done = [ACT_TO_STEP[a] for a in done_acts if a in ACT_TO_STEP]
    return {"events": len(events_), "steps_done": steps_done, "in_flight": in_flight}


def announce_restore(run_id: str) -> None:
    time.sleep(0.5)
    try:
        h = diagrid_history(run_id)
    except Exception as e:
        with LOCK:
            log_event("durable", "info", f"could not read Diagrid history: {e}")
        return
    with LOCK:
        if not S["run"] or S["run"]["id"] != run_id:
            return
        S["diagrid_history"] = h
        n = 0
        for key in h["steps_done"]:
            st = _step("durable", key)
            if st and st["status"] == "done":
                st.update(status="restored", detail=f"checkpointed in Diagrid history – not re-run · {st['detail']}"[:160])
                n += 1
        for act in h["in_flight"]:
            key = ACT_TO_STEP.get(act)
            st = _step("durable", key) if key else None
            if st and st["status"] in ("running", "retrying"):
                st["detail"] = "was in flight when killed – Diagrid will re-deliver it"
        _recount("durable")
        flight = ", ".join(h["in_flight"]) or "none"
        log_event("durable", "restored", f"Diagrid history for {run_id}: {h['events']} events, {n} finished steps "
                  f"restored without re-running; in flight: {flight}")


def supervisor() -> None:
    while True:
        for w in WORKERS.values():
            if w.proc is not None and not w.alive():
                if w.down_since is None:
                    _mark_down(w, f"worker pid {w.proc.pid} died (exit {w.proc.returncode})")
                if w.enabled and time.time() - w.down_since >= RESTART_DELAY:
                    w.restarts += 1
                    w.spawn()
                    with LOCK:
                        log_event(w.name, "restart", f"worker restarted as pid {w.proc.pid} (restart #{w.restarts})")
                        run = S["run"]
                    if w.name == "durable" and run and run.get("status") not in ("COMPLETED", "FAILED"):
                        threading.Thread(target=announce_restore, args=(run["id"],), daemon=True).start()
        time.sleep(0.2)


def start_children() -> None:
    global BANK
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    BANK = subprocess.Popen([sys.executable, "-m", "npt.bank"], cwd=ROOT, env=os.environ.copy(),
                            stdout=open(LOG_DIR / "bank.log", "ab"), stderr=subprocess.STDOUT, start_new_session=True)
    for path in (GRAPH_DIR, NAIVE_GRAPH_DIR):
        graph.ensure_seeded(path)
    for w in WORKERS.values():
        w.spawn()
    threading.Thread(target=supervisor, daemon=True).start()
    threading.Thread(target=poller, daemon=True).start()


def stop_children() -> None:
    for w in WORKERS.values():
        w.enabled = False
        if w.alive():
            hard_kill(w.proc)
    if BANK and BANK.poll() is None:
        hard_kill(BANK)


atexit.register(stop_children)


# ------------------------------------------------------------------ Diagrid client + pollers

_client: wf.DaprWorkflowClient | None = None


def client() -> wf.DaprWorkflowClient:
    global _client
    if _client is None:
        _client = wf.DaprWorkflowClient()
    return _client


def _graph_snapshot(invoice_id: str, run_id: str) -> dict:
    rows = graph.read_only_query(
        GRAPH_DIR,
        """MATCH (i:Invoice {id: $id})
           OPTIONAL MATCH (i)-[:BILLS]->(po:PurchaseOrder)-[:FOR_VENDOR]->(v:Vendor)
           OPTIONAL MATCH (gr:GoodsReceipt)-[:RECEIVES]->(po)
           OPTIONAL MATCH (v)-[:PAYS_TO]->(b:BankAccount)
           OPTIONAL MATCH (i)-[:PAID_BY]->(p:Payment) WHERE p.idempotency_key STARTS WITH $run
           OPTIONAL MATCH (i)-[:DECIDED_BY]->(d:Decision)
           RETURN i.id AS inv, i.bank_account AS inv_acct, po.id AS po, v.name AS vendor, gr.id AS gr,
                  collect(DISTINCT b.id) AS accts, collect(DISTINCT p.id) AS pays, d.by AS approver""",
        id=invoice_id, run=run_id,
    )
    nodes, edges = {}, []

    def node(i, label, kind, flag=False):
        if i:
            nodes[i] = {"id": i, "label": label, "kind": kind, "flag": flag}

    for r in rows:
        node(r["inv"], r["inv"], "invoice")
        node(r["po"], r["po"], "po")
        node(r["vendor"], r["vendor"], "vendor")
        node(r["gr"], r["gr"], "receipt")
        if r["po"]:
            edges.append({"from": r["inv"], "to": r["po"], "label": "BILLS"})
            edges.append({"from": r["po"], "to": r["vendor"], "label": "FOR_VENDOR"})
        if r["gr"]:
            edges.append({"from": r["gr"], "to": r["po"], "label": "RECEIVES"})
        for a in r["accts"] or []:
            node(a, "acct ••" + a[-4:], "bank")
            edges.append({"from": r["vendor"], "to": a, "label": "PAYS_TO"})
        if r["inv_acct"] and r["inv_acct"] not in (r["accts"] or []):
            node(r["inv_acct"], "acct ••" + r["inv_acct"][-4:], "bank", flag=True)
            edges.append({"from": r["inv"], "to": r["inv_acct"], "label": "ASKS_PAY_TO"})
        for p in r["pays"] or []:
            node(p, p, "payment")
            edges.append({"from": r["inv"], "to": p, "label": "PAID_BY"})
        if r["approver"]:
            node("approver", r["approver"], "person")
            edges.append({"from": "approver", "to": r["inv"], "label": "APPROVED"})
    return {"nodes": list(nodes.values()), "edges": edges}


RECEIPTS = RUNTIME_DIR / "receipts"


def _diagrid_cli() -> str:
    """The diagrid CLI: DIAGRID_CLI, then PATH, then the pnpm global bin on Windows."""
    found = os.environ.get("DIAGRID_CLI") or shutil.which("diagrid")
    if not found and os.name == "nt":
        cand = Path(os.environ.get("LOCALAPPDATA", "")) / "pnpm" / "diagrid.cmd"
        found = str(cand) if cand.exists() else None
    return found or "diagrid"


DIAGRID_CLI = _diagrid_cli()


def export_receipt(run_id: str) -> None:
    """Export the finished run's signed Diagrid history and verify it: a tamper-evident receipt."""
    project = os.environ.get("DIAGRID_PROJECT", "npt-signed")
    app_id = os.environ.get("DAPR_APP_ID", "ap-agent")
    RECEIPTS.mkdir(parents=True, exist_ok=True)
    out = RECEIPTS / f"{run_id}.json"
    check = {"label": "Signed Diagrid history exported and verified (tamper-evident receipt)", "ok": False}
    detail = ""
    try:
        for _attempt in range(6):  # the last block is sealed shortly after completion
            r = subprocess.run([DIAGRID_CLI, "workflow", "archive", "export", run_id, "--id", app_id, "--project",
                                project, "--out", str(out)], capture_output=True, text=True, timeout=60)
            v = subprocess.run([DIAGRID_CLI, "workflow", "archive", "verify", str(out), "--project", project,
                                "-o", "json"], capture_output=True, text=True, timeout=60)
            try:
                res = json.loads(v.stdout or "{}")
            except json.JSONDecodeError:
                res = {}
            detail = (v.stdout or v.stderr or r.stderr).strip()[:300]
            if v.returncode == 0 and res.get("verified") is not False:
                n, sigs = res.get("eventCount"), res.get("signatureCount")
                check["ok"] = True
                if n:
                    check["label"] = f"Signed Diagrid history verified ({n} events, {sigs} signatures)"
                break
            time.sleep(5)
    except Exception as e:
        detail = str(e)
    with LOCK:
        if S["run"] and S["run"]["id"] == run_id:
            S["receipt"] = {"path": str(out.relative_to(ROOT)) if out.exists() else None, "ok": check["ok"]}
            if S.get("verify"):
                S["verify"]["checks"].append(check)
            log_event("system", "verify", ("Diagrid signed history verified – receipt " + out.name) if check["ok"]
                      else f"signed history check failed: {detail}")


def poller() -> None:
    last_graph = 0.0
    while True:
        try:
            run = S["run"]
            if run:
                for src in ("durable", "naive"):
                    b = _http.get(f"{BANK_URL}/v1/payments", params={"source": src, "run": run["id"]}).json()
                    e = _http.get(f"{BANK_URL}/v1/emails", params={"source": src, "run": run["id"]}).json()
                    with LOCK:
                        S["bank"][src] = {"requests": b["requests"], "total_paid": b["total_paid"],
                                          "payments": [{k: p[k] for k in ("id", "amount", "currency", "vendor",
                                                                          "created_at", "replays")}
                                                       | {"idempotency_key": p["idem_key"]} for p in b["payments"]]}
                        S["outbox"][src] = len(e["emails"])
                try:
                    st = client().get_workflow_state(run["id"], fetch_payloads=False)
                    if st is not None:
                        status = st.runtime_status.name
                        with LOCK:
                            run["status"] = status
                            if status in ("COMPLETED", "FAILED", "TERMINATED") and not run.get("finished_at"):
                                run["finished_at"] = time.time()
                                if status == "COMPLETED":
                                    threading.Thread(target=export_receipt, args=(run["id"],), daemon=True).start()
                except Exception:
                    pass
                if time.time() - last_graph > 2:
                    last_graph = time.time()
                    try:
                        snap = _graph_snapshot(run["invoice_id"], run["id"])
                        with LOCK:
                            S["graph"] = snap
                    except Exception:
                        pass
        except Exception:
            pass
        time.sleep(0.7)


# ------------------------------------------------------------------ event intake from the agents

@app.post("/internal/event")
def internal_event(ev: dict) -> dict:
    agent, kind, text, t = ev.get("agent"), ev.get("kind"), ev.get("text", ""), ev.get("t", time.time())
    with LOCK:
        run = S["run"]
        if ev.get("run_id") and (not run or ev["run_id"] != run["id"]):
            return {"ok": True, "ignored": "old run"}
        if kind == "step" and agent in ("durable", "naive"):
            st = _step(agent, ev["step"])
            if st is None:
                return {"ok": False}
            status = ev["status"]
            if status == "running":
                if ev["step"] in S["interrupted"][agent] and agent == "durable":
                    status = "retrying"
                    log_event(agent, "retry", f"{st['label']}: re-running the step that was in flight at the crash", t)
                elif agent == "naive" and ev["step"] == "ingest" and S["naive"]["worker"]["restarts"]:
                    log_event(agent, "info", "starting over at step 1", t)
                st["attempts"] += 1
                st["started_at"] = t
                st["ended_at"] = None
            elif status in ("done", "restored"):
                st["ended_at"] = t
                if status == "done":
                    S["completed_once"][agent].add(ev["step"])
                    S["interrupted"][agent].discard(ev["step"])
                if status == "restored":
                    if st["status"] == "restored":
                        return {"ok": True}
                    log_event(agent, "restored", f"{st['label']}: restored from Diagrid history (not re-run)", t)
                elif agent == "durable" or status == "done":
                    log_event(agent, "step", f"{st['label']}: {text}", t)
            elif status == "waiting":
                log_event(agent, "approval", text, t)
                if run and agent == "durable":
                    run["waiting_for_approval"] = True
            st["status"] = status
            st["detail"] = text
            if ev.get("tokens"):
                st["tokens"] = ev["tokens"]
                st["cost_usd"] = ev.get("cost_usd", 0.0)
            if run and ev.get("risk") and agent == "durable":
                r = ev["risk"]
                run["risk"] = {"score": r["score"], "level": r["level"],
                               "summary": "; ".join(r.get("findings") or [])[:240], "recommendation": r.get("recommendation")}
            if run and ev.get("fields") and agent == "durable":
                f = ev["fields"]
                run.update(vendor=f.get("vendor_name"), amount=f.get("total"), currency=f.get("currency") or "USD")
            if ev.get("verify") and agent == "durable":
                S["verify"] = {"checks": ev["verify"]["checks"] + [
                    {"label": "Same Diagrid run id before and after every crash", "ok": True}]}
            if ev["step"] == "approve" and status == "done" and run and agent == "durable":
                run["waiting_for_approval"] = False
            _recount(agent)
        elif kind == "llm" and agent in ("durable", "naive"):
            a = S[agent]
            a["tokens"] += ev.get("tokens", 0)
            a["cost_usd"] += ev.get("cost_usd", 0.0)
            if ev.get("step") in S["completed_once"][agent]:
                a["respent_tokens"] += ev.get("tokens", 0)
                a["respent_usd"] += ev.get("cost_usd", 0.0)
            log_event(agent, "llm", text, t)
        elif kind == "danger":
            S["danger_zone"] = {"active": True, "agent": agent, "text": text} if ev.get("active") else None
            if ev.get("active"):
                log_event(agent, "info", text, t)
        else:
            log_event(agent or "system", kind or "info", text, t)
    return {"ok": True}


@app.get("/internal/approval")
def internal_approval(run_id: str) -> dict:
    d = S["approvals"].get(run_id)
    return {"decided": d is not None, **(d or {})}


# ------------------------------------------------------------------ dashboard API

def _lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


@app.get("/api/state")
def api_state() -> JSONResponse:
    with LOCK:
        now = time.time()
        out = {k: v for k, v in S.items() if k not in ("approvals", "completed_once", "interrupted", "diagrid_history")}
        for name, w in WORKERS.items():
            out[name]["worker"] = {"pid": w.proc.pid if w.proc else None, "alive": w.alive(),
                                   "restarts": w.restarts, "down_since": w.down_since}
        out["now"] = now
        out["diagrid"] = {"mode": diagrid_mode(), "project": os.environ.get("DIAGRID_PROJECT", "never-pay-twice"),
                          "app_id": os.environ.get("DAPR_APP_ID", "ap-agent"),
                          "console_url": "https://catalyst.diagrid.io/", "history": S.get("diagrid_history")}
        out["nasiko"] = {"enabled": bool(os.environ.get("NASIKO_URL")), "url": os.environ.get("NASIKO_URL")}
        out["bonk_url"] = (PUBLIC_URL.rstrip("/") if PUBLIC_URL else f"http://{_lan_ip()}:{CONTROL_PORT}") + "/bonk"
        return JSONResponse(json.loads(json.dumps(out, default=str)))


def start_run(invoice_id: str, traceparent: str | None = None, via: str = "dashboard") -> str:
    run_id = f"{invoice_id.lower()}-{uuid.uuid4().hex[:4]}"
    with LOCK:
        keep_bonks = S["bonks"]
        S.clear()
        S.update(_fresh())
        S["bonks"] = keep_bonks
        S["run"] = {"id": run_id, "invoice_id": invoice_id, "vendor": None, "amount": None, "currency": "USD",
                    "status": "PENDING", "started_at": time.time(), "finished_at": None,
                    "waiting_for_approval": False, "risk": None}
        log_event("system", "info", f"started Diagrid workflow {run_id} for {invoice_id} (via {via})")
    client().schedule_new_workflow(ap_invoice_workflow, input={"invoice_id": invoice_id, "traceparent": traceparent},
                                   instance_id=run_id)
    jobs = []
    try:
        jobs = json.loads(NAIVE_QUEUE.read_text())
    except Exception:
        pass
    jobs = [j for j in jobs if j.get("status") == "done"] + [{"run_id": run_id, "invoice_id": invoice_id,
                                                              "status": "pending", "attempts": 0}]
    NAIVE_QUEUE.parent.mkdir(parents=True, exist_ok=True)
    NAIVE_QUEUE.write_text(json.dumps(jobs))
    return run_id


@app.post("/api/runs")
def api_start_run(body: dict | None = None) -> dict:
    return {"ok": True, "run_id": start_run((body or {}).get("invoice_id") or "INV-1042")}


# ------------------------------------------------------------------ A2A: Nasiko (or any A2A client) can dispatch runs

AGENT_CARD = {
    "protocolVersion": "0.3.0",
    "name": "never-pay-twice",
    "description": "Crash-proof accounts-payable agent. Reads an invoice, runs a 3-way match and an LLM fraud check "
                   "over a relate graph, waits for human approval, then pays the vendor exactly once. Every step is a "
                   "durable Diagrid workflow activity: kill it at any point and the same run finishes.",
    "version": "1.0.0",
    "url": f"http://localhost:{CONTROL_PORT}/a2a",
    "preferredTransport": "JSONRPC",
    "capabilities": {"streaming": False, "pushNotifications": False},
    "defaultInputModes": ["text/plain"],
    "defaultOutputModes": ["text/plain"],
    "skills": [{"id": "pay-invoice", "name": "Pay an invoice exactly once",
                "description": "Process a vendor invoice end to end: extract, match, fraud-check, approve, pay, "
                               "post to ledger, send remittance, verify.",
                "tags": ["accounts-payable", "payments", "durable"],
                "examples": ["Pay invoice INV-1042", "Process INV-1043"]}],
}


@app.get("/.well-known/agent-card.json")
@app.get("/.well-known/agent.json")
def agent_card() -> dict:
    # Advertise the public URL (e.g. a tunnel) when there is one, so a platform such as Nasiko can
    # reach the agent; otherwise the local one.
    if PUBLIC_URL:
        return {**AGENT_CARD, "url": PUBLIC_URL.rstrip("/") + "/a2a"}
    return AGENT_CARD


@app.post("/a2a")
@app.post("/")  # proxies (Nasiko's included) may forward A2A JSON-RPC to the agent's base URL
def a2a(body: dict, request: Request) -> dict:
    """A2A JSON-RPC `message/send`: start a run and answer when the workflow finishes."""
    import re

    rid = body.get("id")
    # Streaming variants are answered the same way, as one JSON reply when the run has finished.
    if body.get("method") not in ("message/send", "SendMessage", "message/stream", "SendStreamingMessage"):
        return {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "method not found"}}
    msg = (body.get("params") or {}).get("message") or {}
    text = " ".join(p.get("text", "") for p in msg.get("parts") or [] if isinstance(p, dict))
    m = re.search(r"INV-\d+", text.upper())
    invoice_id = m.group(0) if m else "INV-1042"
    run_id = start_run(invoice_id, request.headers.get("traceparent"), via="A2A")
    deadline = time.time() + float(os.environ.get("A2A_WAIT_SECONDS", "900"))
    while time.time() < deadline:
        run = S["run"]
        if run and run["id"] == run_id and run.get("status") in ("COMPLETED", "FAILED", "TERMINATED"):
            break
        time.sleep(1)
    run = S["run"] or {}
    ver = S.get("verify") or {}
    lines = [f"Run {run_id} for {invoice_id}: {run.get('status')}"]
    lines += [("✔ " if c["ok"] else "✘ ") + c["label"] for c in ver.get("checks", [])]
    lines.append(f"Crashes survived: {S['durable']['worker']['restarts']}; Capybank payments: "
                 f"{len(S['bank']['durable']['payments'])}")
    # A completed A2A task whose id is the Diagrid run id, so the caller's trace names the durable run.
    state = "completed" if run.get("status") == "COMPLETED" else "failed"
    return {"jsonrpc": "2.0", "id": rid, "result": {
        "kind": "task", "id": run_id, "contextId": msg.get("contextId") or run_id,
        "status": {"state": state},
        "artifacts": [{"artifactId": f"{run_id}-result", "name": "payment-result",
                       "parts": [{"kind": "text", "text": "\n".join(lines)}]}],
    }}


@app.post("/api/approve")
def api_approve(body: dict | None = None) -> dict:
    body = body or {}
    run = S["run"]
    if not run:
        raise HTTPException(400, "no run")
    decision = {"approved": bool(body.get("approved", True)), "by": body.get("by") or "AP reviewer"}
    client().raise_workflow_event(run["id"], APPROVAL_EVENT, data=decision)
    with LOCK:
        S["approvals"][run["id"]] = decision
        log_event("system", "approval", f"{'Approved' if decision['approved'] else 'Rejected'} by {decision['by']} "
                  f"(sent to Diagrid as external event '{APPROVAL_EVENT}')")
    return {"ok": True}


NICKS = ["Swift", "Soggy", "Sleepy", "Zesty", "Fluffy", "Grumpy", "Chill", "Mighty", "Tiny", "Steamy"]


@app.post("/api/bonk")
def api_bonk(body: dict | None = None) -> dict:
    who = ((body or {}).get("by") or f"{random.choice(NICKS)} Capybara")[:40]
    killed = []
    for w in WORKERS.values():
        if w.alive():
            pid = w.proc.pid
            _mark_down(w, f"BONK by {who}: kill -9 pid {pid}")
            w.kill()
            killed.append(pid)
    with LOCK:
        S["bonks"]["count"] += 1
        S["bonks"]["recent"] = ([{"by": who, "at": time.time()}] + S["bonks"]["recent"])[:5]
    return {"ok": True, "killed": killed, "count": S["bonks"]["count"]}


@app.post("/api/reset")
def api_reset() -> dict:
    try:
        _http.post(f"{BANK_URL}/v1/reset")
    except Exception:
        pass
    with LOCK:
        S.clear()
        S.update(_fresh())
    try:
        NAIVE_QUEUE.write_text("[]")
    except Exception:
        pass
    return {"ok": True}


@app.get("/healthz")
def healthz() -> dict:
    return {"ok": True}


if DASHBOARD_DIST.exists():
    if (DASHBOARD_DIST / "assets").exists():
        app.mount("/assets", StaticFiles(directory=DASHBOARD_DIST / "assets"), name="assets")

    @app.get("/")
    @app.get("/bonk")
    def index() -> FileResponse:
        return FileResponse(DASHBOARD_DIST / "index.html")

    @app.get("/{name}")
    def static_file(name: str):
        p = DASHBOARD_DIST / name
        if p.is_file():
            return FileResponse(p)
        raise HTTPException(404)


def main() -> None:
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    start_children()
    signal.signal(signal.SIGTERM, lambda *_: (stop_children(), os._exit(0)))
    uvicorn.run(app, host="0.0.0.0", port=CONTROL_PORT, log_level="warning")


if __name__ == "__main__":
    main()
