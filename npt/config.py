"""Settings shared by every process (control plane, durable worker, naive worker, Capybank)."""

from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env", override=False)

DATA_DIR = ROOT / "data"
INVOICES_DIR = DATA_DIR / "invoices"
RUNTIME_DIR = Path(os.environ.get("NPT_RUNTIME_DIR", str(DATA_DIR / "runtime")))
GRAPH_DIR = RUNTIME_DIR / "graph"  # relate directory store owned by the durable worker
NAIVE_GRAPH_DIR = RUNTIME_DIR / "graph-naive"  # the naive twin's own copy
BANK_DB = RUNTIME_DIR / "capybank.sqlite"
NAIVE_QUEUE = RUNTIME_DIR / "naive-jobs.json"
DASHBOARD_DIST = ROOT / "apps" / "dashboard" / "dist"

CONTROL_PORT = int(os.environ.get("NPT_CONTROL_PORT", "8000"))
BANK_PORT = int(os.environ.get("NPT_BANK_PORT", "8100"))
CONTROL_URL = os.environ.get("NPT_CONTROL_URL", f"http://127.0.0.1:{CONTROL_PORT}")
BANK_URL = os.environ.get("NPT_BANK_URL", f"http://127.0.0.1:{BANK_PORT}")
PUBLIC_URL = os.environ.get("NPT_PUBLIC_URL", "")  # e.g. a tunnel URL for the QR code

# Demo pacing: real work is fast, so each step "thinks" a little so people can follow (and bonk).
STEP_DELAY = float(os.environ.get("NPT_STEP_DELAY", "1.5"))
DANGER_ZONE_SECONDS = float(os.environ.get("NPT_DANGER_ZONE_SECONDS", "6"))
RESTART_DELAY = float(os.environ.get("NPT_RESTART_DELAY", "3"))
AUTO_APPROVE_SECONDS = float(os.environ.get("NPT_AUTO_APPROVE_SECONDS", "0"))  # 0: wait for a human

LLM_BASE_URL = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1")
LLM_API_KEY = os.environ.get("OPENAI_API_KEY", "")
LLM_MODEL = os.environ.get("OPENAI_MODEL", "gpt-6-luna")
LLM_THINKING = os.environ.get("LLM_THINKING", "off").lower() == "on"
# Price used for the cost meter (USD per 1M tokens). Override to match your provider.
LLM_PRICE_IN = float(os.environ.get("LLM_PRICE_IN_PER_M", "0.25"))
LLM_PRICE_OUT = float(os.environ.get("LLM_PRICE_OUT_PER_M", "2.00"))

WORKFLOW_NAME = "ap_invoice_workflow"
APPROVAL_EVENT = "approval"

STEPS: list[tuple[str, str]] = [
    ("ingest", "Receive invoice"),
    ("extract", "Read invoice (LLM)"),
    ("match", "3-way match: PO + receipt"),
    ("investigate", "Fraud check (LLM + graph)"),
    ("approve", "Wait for human approval"),
    ("pay", "Pay vendor (Capybank)"),
    ("ledger", "Post to ledger"),
    ("remit", "Email remittance"),
    ("verify", "Verify: never paid twice"),
]
STEP_KEYS = [k for k, _ in STEPS]
STEP_LABELS = dict(STEPS)


def diagrid_mode() -> str:
    """'catalyst' when the worker talks to Diagrid Cloud, else 'local' (a local Dapr sidecar)."""
    return "catalyst" if "diagrid.io" in os.environ.get("DAPR_GRPC_ENDPOINT", "") else "local"
