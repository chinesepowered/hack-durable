"""Fire-and-forget progress events from the agents to the control plane (for the dashboard).

Durable state never depends on these: it lives in Diagrid (workflow history), relate (graph
memory) and Capybank. If the control plane is down, events are simply dropped.
"""

from __future__ import annotations

import time

import httpx

from .config import CONTROL_URL

_client = httpx.Client(timeout=1.0)


def emit(agent: str, kind: str, text: str = "", **data) -> None:
    payload = {"t": time.time(), "agent": agent, "kind": kind, "text": text, **data}
    try:
        _client.post(f"{CONTROL_URL}/internal/event", json=payload)
    except Exception:
        pass


def step(agent: str, run_id: str, key: str, status: str, detail: str = "", **data) -> None:
    emit(agent, "step", detail, run_id=run_id, step=key, status=status, **data)
