"""Capybank: a tiny mock bank with Stripe-style `Idempotency-Key` support.

It stands in for the outside world: once money leaves, it can't be "un-sent" by rolling back the
agent. A request repeated with the same Idempotency-Key returns the original payment instead of
paying again (and is counted as a replay), which is what makes the durable agent's retried
`pay` activity safe. Requests without a key are always executed, which is how the naive agent
ends up paying twice.
"""

from __future__ import annotations

import secrets
import sqlite3
import threading
import time

import uvicorn
from fastapi import FastAPI, Header, Response
from pydantic import BaseModel

from .config import BANK_DB, BANK_PORT

app = FastAPI(title="Capybank (sandbox)")
_lock = threading.Lock()
_db: sqlite3.Connection | None = None


def db() -> sqlite3.Connection:
    global _db
    if _db is None:
        BANK_DB.parent.mkdir(parents=True, exist_ok=True)
        _db = sqlite3.connect(BANK_DB, check_same_thread=False, isolation_level=None)
        _db.execute("PRAGMA journal_mode=WAL")
        _db.executescript(
            """
            CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, source TEXT, run TEXT, idem_key TEXT, invoice TEXT,
              vendor TEXT, account TEXT, amount REAL, currency TEXT, memo TEXT, created_at REAL, replays INTEGER DEFAULT 0);
            CREATE UNIQUE INDEX IF NOT EXISTS payments_key ON payments(source, idem_key) WHERE idem_key IS NOT NULL;
            CREATE TABLE IF NOT EXISTS emails (id TEXT PRIMARY KEY, source TEXT, run TEXT, idem_key TEXT, recipient TEXT,
              subject TEXT, body TEXT, created_at REAL, replays INTEGER DEFAULT 0);
            CREATE UNIQUE INDEX IF NOT EXISTS emails_key ON emails(source, idem_key) WHERE idem_key IS NOT NULL;
            CREATE TABLE IF NOT EXISTS requests (n INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT, run TEXT, kind TEXT,
              idem_key TEXT, replayed INTEGER, at REAL);
            """
        )
    return _db


class PaymentIn(BaseModel):
    source: str = "durable"
    run: str = ""
    invoice: str
    vendor: str
    account: str
    amount: float
    currency: str = "USD"
    memo: str = ""


class EmailIn(BaseModel):
    source: str = "durable"
    run: str = ""
    recipient: str
    subject: str
    body: str = ""


def _row(cur, r):
    return {d[0]: r[i] for i, d in enumerate(cur.description)}


@app.get("/healthz")
def healthz():
    return {"ok": True}


@app.post("/v1/payments")
def create_payment(p: PaymentIn, response: Response, idempotency_key: str | None = Header(default=None)):
    time.sleep(0.4)  # the network is never instant
    with _lock:
        c = db()
        if idempotency_key:
            cur = c.execute("SELECT * FROM payments WHERE source=? AND idem_key=?", (p.source, idempotency_key))
            r = cur.fetchone()
            if r:
                c.execute("UPDATE payments SET replays = replays + 1 WHERE id=?", (r[0],))
                c.execute("INSERT INTO requests(source, run, kind, idem_key, replayed, at) VALUES (?,?,?,?,?,?)",
                          (p.source, p.run, "payment", idempotency_key, 1, time.time()))
                response.headers["Idempotent-Replayed"] = "true"
                out = _row(cur, r)
                out["replays"] += 1
                return {**out, "idempotent_replayed": True}
        pid = "pay_" + secrets.token_hex(4)
        now = time.time()
        c.execute(
            "INSERT INTO payments(id, source, run, idem_key, invoice, vendor, account, amount, currency, memo, created_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (pid, p.source, p.run, idempotency_key, p.invoice, p.vendor, p.account, p.amount, p.currency, p.memo, now),
        )
        c.execute("INSERT INTO requests(source, run, kind, idem_key, replayed, at) VALUES (?,?,?,?,?,?)",
                  (p.source, p.run, "payment", idempotency_key, 0, now))
        cur = c.execute("SELECT * FROM payments WHERE id=?", (pid,))
        return {**_row(cur, cur.fetchone()), "idempotent_replayed": False}


@app.get("/v1/payments")
def list_payments(source: str = "durable", invoice: str | None = None, run: str | None = None):
    with _lock:
        c = db()
        sql, args = "SELECT * FROM payments WHERE source=?", [source]
        if invoice:
            sql += " AND invoice=?"
            args.append(invoice)
        if run:
            sql += " AND run=?"
            args.append(run)
        cur = c.execute(sql + " ORDER BY created_at", args)
        pays = [_row(cur, r) for r in cur.fetchall()]
        rq, rargs = "SELECT count(*) FROM requests WHERE source=? AND kind='payment'", [source]
        if run:
            rq += " AND run=?"
            rargs.append(run)
        n = c.execute(rq, rargs).fetchone()[0]
    return {"requests": n, "payments": pays, "total_paid": round(sum(p["amount"] for p in pays), 2)}


@app.post("/v1/emails")
def send_email(e: EmailIn, response: Response, idempotency_key: str | None = Header(default=None)):
    with _lock:
        c = db()
        if idempotency_key:
            cur = c.execute("SELECT * FROM emails WHERE source=? AND idem_key=?", (e.source, idempotency_key))
            r = cur.fetchone()
            if r:
                c.execute("UPDATE emails SET replays = replays + 1 WHERE id=?", (r[0],))
                response.headers["Idempotent-Replayed"] = "true"
                return {**_row(cur, r), "idempotent_replayed": True}
        eid = "msg_" + secrets.token_hex(4)
        c.execute("INSERT INTO emails(id, source, run, idem_key, recipient, subject, body, created_at)"
                  " VALUES (?,?,?,?,?,?,?,?)",
                  (eid, e.source, e.run, idempotency_key, e.recipient, e.subject, e.body, time.time()))
        return {"id": eid, "idempotent_replayed": False}


@app.get("/v1/emails")
def list_emails(source: str = "durable", run: str | None = None):
    with _lock:
        sql, args = "SELECT * FROM emails WHERE source=?", [source]
        if run:
            sql += " AND run=?"
            args.append(run)
        cur = db().execute(sql + " ORDER BY created_at", args)
        return {"emails": [_row(cur, r) for r in cur.fetchall()]}


@app.post("/v1/reset")
def reset():
    with _lock:
        c = db()
        c.executescript("DELETE FROM payments; DELETE FROM emails; DELETE FROM requests;")
    return {"ok": True}


def main() -> None:
    uvicorn.run(app, host="127.0.0.1", port=BANK_PORT, log_level="warning")


if __name__ == "__main__":
    main()
