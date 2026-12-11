"""relate graph memory: vendors, bank accounts, POs, receipts, invoices, findings, payments, ledger.

relate is an embedded Cypher graph database. Each agent process owns one writable directory store.
A relate connection belongs to the thread that opened it, so `GraphStore` runs every statement on
one dedicated thread. Under relate's default `full` durability mode a commit returns only after its
write-ahead-log record is on disk, so a `kill -9` never loses an acknowledged write: the next open
replays the WAL. The control plane reads the same store read-only, beside the writer.
"""

from __future__ import annotations

import difflib
import os
import queue
import threading
from concurrent.futures import Future
from pathlib import Path
from typing import Any, Callable

os.environ.setdefault("RELATE_DURABILITY_MODE", "full")
os.environ.setdefault("RELATE_TELEMETRY", "off")

import relate  # noqa: E402


def rows(cursor) -> list[dict[str, Any]]:
    keys = cursor.keys()
    return [{k: rec[k] for k in keys} for rec in cursor.fetchall()]


class GraphStore:
    """One writable relate connection, used from one thread; call `run(fn)` from any thread."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self._q: queue.Queue = queue.Queue()
        self._ready = threading.Event()
        self._error: BaseException | None = None
        threading.Thread(target=self._loop, name=f"relate:{self.path.name}", daemon=True).start()
        self._ready.wait(30)
        if self._error:
            raise self._error

    def _loop(self) -> None:
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            conn = relate.connect(database=str(self.path))
        except BaseException as e:  # surfaced to the constructor
            self._error = e
            self._ready.set()
            return
        self._ready.set()
        while True:
            fn, fut = self._q.get()
            if fn is None:
                conn.close()
                fut.set_result(None)
                return
            try:
                fut.set_result(fn(conn))
            except BaseException as e:
                fut.set_exception(e)

    def run(self, fn: Callable[[Any], Any], timeout: float = 30) -> Any:
        fut: Future = Future()
        self._q.put((fn, fut))
        return fut.result(timeout)

    def query(self, cypher: str, **params) -> list[dict[str, Any]]:
        return self.run(lambda c: rows(c.execute(cypher, params)))

    def close(self) -> None:
        fut: Future = Future()
        self._q.put((None, fut))
        fut.result(10)


def read_only_query(path: Path, cypher: str, **params) -> list[dict[str, Any]]:
    """A frozen read-only view of a store another process may be writing (directory stores only)."""
    conn = relate.connect(database=str(path), read_only=True)
    try:
        return rows(conn.execute(cypher, params))
    finally:
        conn.close()


# ----------------------------------------------------------------------------- seed data

SEED = [
    "CREATE CONSTRAINT vendor_id IF NOT EXISTS FOR (v:Vendor) REQUIRE v.id IS UNIQUE",
    "CREATE CONSTRAINT invoice_id IF NOT EXISTS FOR (i:Invoice) REQUIRE i.id IS UNIQUE",
    "MERGE (:Company {name: 'Capybara Hot Springs Resort'})",
    # vendors and their bank accounts (vendor master data)
    """UNWIND $vendors AS v
       MERGE (x:Vendor {id: v.id})
       SET x.name = v.name, x.created_at = v.created, x.category = v.category, x.contact = v.contact
       MERGE (b:BankAccount {id: v.account})
       SET b.bank = v.bank, b.last4 = right(v.account, 4)
       MERGE (x)-[p:PAYS_TO]->(b)
       SET p.since = v.since""",
    # purchase orders and goods receipts
    """UNWIND $pos AS p
       MATCH (v:Vendor {id: p.vendor})
       MERGE (po:PurchaseOrder {id: p.id})
       SET po.amount = p.amount, po.currency = 'USD', po.item = p.item, po.qty = p.qty,
           po.unit_price = p.unit_price, po.created_at = p.created
       MERGE (po)-[:FOR_VENDOR]->(v)
       MERGE (gr:GoodsReceipt {id: p.receipt})
       SET gr.qty = p.received, gr.received_at = p.received_at
       MERGE (gr)-[:RECEIVES]->(po)""",
    # history: invoices already paid
    """UNWIND $history AS h
       MATCH (v:Vendor {id: h.vendor}), (po:PurchaseOrder {id: h.po})
       MERGE (i:Invoice {id: h.id})
       SET i.number = h.id, i.amount = h.amount, i.status = 'paid', i.paid_at = h.paid_at
       MERGE (i)-[:FROM]->(v)
       MERGE (i)-[:BILLS]->(po)""",
]

VENDORS = [
    {"id": "V-001", "name": "Pampas Produce Co.", "category": "hay & fresh grass", "contact": "ap@pampasproduce.example",
     "created": "2023-02-01", "account": "ACCT-0047-4821", "bank": "First Andean Bank", "since": "2023-02-01"},
    {"id": "V-002", "name": "Yuzu Citrus Farms", "category": "yuzu & citrus", "contact": "billing@yuzufarms.example",
     "created": "2024-05-12", "account": "ACCT-0112-7310", "bank": "Kochi Shinkin", "since": "2024-05-12"},
    {"id": "V-003", "name": "Onsen Supply KK", "category": "bath salts & towels", "contact": "invoices@onsensupply.example",
     "created": "2022-09-30", "account": "ACCT-0230-5502", "bank": "Beppu Bank", "since": "2022-09-30"},
    # a fraud ring: two brand-new look-alike vendors paid into the same account
    {"id": "V-104", "name": "Pampass Produce Ltd", "category": "hay & fresh grass", "contact": "pay@pampass-produce.example",
     "created": "2026-11-28", "account": "ACCT-9930-0666", "bank": "Offshore Trust Bank", "since": "2026-11-28"},
    {"id": "V-105", "name": "Onsen Supplies Co", "category": "bath salts & towels", "contact": "billing@onsen-supplies.example",
     "created": "2026-11-29", "account": "ACCT-9930-0666", "bank": "Offshore Trust Bank", "since": "2026-11-29"},
]

POS = [
    {"id": "PO-7781", "vendor": "V-001", "item": "Premium timothy hay bales", "qty": 1230, "unit_price": 15.0,
     "amount": 18450.0, "created": "2026-11-20", "receipt": "GR-5521", "received": 1230, "received_at": "2026-12-08"},
    {"id": "PO-7790", "vendor": "V-002", "item": "Fresh yuzu (kg)", "qty": 400, "unit_price": 9.5,
     "amount": 3800.0, "created": "2026-11-25", "receipt": "GR-5530", "received": 400, "received_at": "2026-12-09"},
]

def seed(store: GraphStore) -> None:
    def _seed(conn):
        for stmt in SEED:
            conn.execute(stmt, {"vendors": VENDORS, "pos": POS, "history": []})
        return True

    store.run(_seed)


def ensure_seeded(path: Path) -> None:
    store = GraphStore(path)
    try:
        if not store.query("MATCH (v:Vendor) RETURN count(v) AS n")[0]["n"]:
            seed(store)
    finally:
        store.close()


# ----------------------------------------------------------------------------- fraud-check tools

TOOLS = [
    {"type": "function", "function": {
        "name": "vendor_profile",
        "description": "Vendor master data: when the vendor was created, its bank accounts (and since when), "
                       "how many purchase orders it has, and any other vendors with look-alike names.",
        "parameters": {"type": "object", "properties": {"vendor_name": {"type": "string"}},
                       "required": ["vendor_name"]}}},
    {"type": "function", "function": {
        "name": "who_else_uses_account",
        "description": "List every vendor that is paid into the given bank account. More than one vendor on one "
                       "account is a classic fraud signal.",
        "parameters": {"type": "object", "properties": {"account": {"type": "string"}}, "required": ["account"]}}},
    {"type": "function", "function": {
        "name": "invoices_for_po",
        "description": "Every invoice already recorded against a purchase order (to catch duplicate billing).",
        "parameters": {"type": "object", "properties": {"po_number": {"type": "string"}}, "required": ["po_number"]}}},
]


def tool_vendor_profile(store: GraphStore, vendor_name: str) -> dict:
    rows_ = store.query(
        """MATCH (v:Vendor) WHERE toLower(v.name) = toLower($name)
           OPTIONAL MATCH (v)-[p:PAYS_TO]->(b:BankAccount)
           OPTIONAL MATCH (po:PurchaseOrder)-[:FOR_VENDOR]->(v)
           RETURN v.id AS id, v.name AS name, v.created_at AS created_at,
                  collect(DISTINCT b.id) AS accounts, collect(DISTINCT p.since) AS account_since,
                  count(DISTINCT po) AS purchase_orders""",
        name=vendor_name,
    )
    names = [r["name"] for r in store.query("MATCH (v:Vendor) RETURN v.name AS name")]
    lookalikes = [n for n in names if n.lower() != vendor_name.lower()
                  and difflib.SequenceMatcher(None, n.lower(), vendor_name.lower()).ratio() > 0.8]
    if not rows_:
        return {"found": False, "vendor_name": vendor_name, "lookalike_vendors": lookalikes}
    r = rows_[0]
    return {"found": True, **r, "lookalike_vendors": lookalikes}


def tool_who_else_uses_account(store: GraphStore, account: str) -> dict:
    vendors = store.query(
        """MATCH (b:BankAccount {id: $acct})<-[p:PAYS_TO]-(v:Vendor)
           RETURN v.name AS vendor, v.created_at AS vendor_created, p.since AS since ORDER BY vendor""",
        acct=account,
    )
    return {"account": account, "vendors": vendors, "vendor_count": len(vendors)}


def tool_invoices_for_po(store: GraphStore, po_number: str) -> dict:
    inv = store.query(
        """MATCH (i:Invoice)-[:BILLS]->(po:PurchaseOrder {id: $po})
           OPTIONAL MATCH (i)-[:FROM]->(v:Vendor)
           RETURN i.id AS invoice, i.amount AS amount, i.status AS status, v.name AS vendor ORDER BY invoice""",
        po=po_number,
    )
    return {"po_number": po_number, "invoices": inv}


def run_tool(store: GraphStore, name: str, args: dict) -> dict:
    if name == "vendor_profile":
        return tool_vendor_profile(store, str(args.get("vendor_name", "")))
    if name == "who_else_uses_account":
        return tool_who_else_uses_account(store, str(args.get("account", "")))
    if name == "invoices_for_po":
        return tool_invoices_for_po(store, str(args.get("po_number", "")))
    return {"error": f"unknown tool {name}"}
