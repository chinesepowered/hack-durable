"""Nasiko integration: LLM calls through Nasiko's router, attributed to the run's flow.

When Nasiko dispatches a task to this agent (A2A `message/send`, see control.py), it opens a
flow and sends a W3C `traceparent` whose trace id is the flow id. We store that traceparent in
the Diagrid workflow's input, so it survives any crash: every LLM call of the run, before and
after a restart, carries the same trace id, and Nasiko's TokenOps attributes it to the same
flow and session. Calls authenticate with the agent's identity token, which we mint with the
user's Nasiko login. If Nasiko refuses a call (flow ended, token expired), the agent falls back
to the provider directly: observability must never stop a payment run.
"""

from __future__ import annotations

import json
import os
import secrets
import threading
import time
from pathlib import Path

import httpx

ENABLED = os.environ.get("NASIKO_ROUTER", "").lower() in ("1", "true", "yes")
AGENT_NAME = os.environ.get("NASIKO_AGENT_NAME", "never-pay-twice")
_lock = threading.Lock()
_token: tuple[str, float] | None = None


def _cluster() -> tuple[str, str]:
    """(url, session token) from NASIKO_URL/NASIKO_TOKEN or the `nasiko` CLI login."""
    url, tok = os.environ.get("NASIKO_URL", ""), os.environ.get("NASIKO_TOKEN", "")
    if not (url and tok):
        cfg = json.loads((Path.home() / ".nasiko" / "config.json").read_text())
        entry = cfg["clusters"][cfg["active"]]
        url, tok = url or entry["url"], tok or entry["token"]
    return url.rstrip("/"), tok


def agent_id() -> str:
    if os.environ.get("NASIKO_AGENT_ID"):
        return os.environ["NASIKO_AGENT_ID"]
    url, tok = _cluster()
    agents = httpx.get(f"{url}/api/agents", headers={"Authorization": f"Bearer {tok}"}, timeout=10).json()
    return next(a["id"] for a in agents if a["name"] == AGENT_NAME)


def routing_token() -> str:
    """The agent's short-lived identity token for the LLM router (cached until shortly before expiry)."""
    global _token
    with _lock:
        if _token and _token[1] > time.time() + 60:
            return _token[0]
        url, tok = _cluster()
        r = httpx.post(f"{url}/api/agents/{agent_id()}/llm-token", headers={"Authorization": f"Bearer {tok}"},
                       json={}, timeout=10)
        r.raise_for_status()
        _token = (r.json()["data"]["token"], time.time() + 9 * 60)
        return _token[0]


def router_base_url() -> str:
    return _cluster()[0] + "/v1"


def child_traceparent(traceparent: str) -> str:
    """Same trace (flow) id, a new span id for this call."""
    parts = traceparent.split("-")
    return f"00-{parts[1]}-{secrets.token_hex(8)}-01" if len(parts) == 4 else traceparent


def complete_flow(traceparent: str) -> None:
    try:
        url, tok = _cluster()
        flow_id = traceparent.split("-")[1]
        httpx.post(f"{url}/api/flows/{flow_id}/complete", headers={"Authorization": f"Bearer {tok}"}, json={},
                   timeout=10)
    except Exception:
        pass
