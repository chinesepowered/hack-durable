"""The guarantees the demo relies on, without Diagrid or an LLM in the loop."""

import os
import tempfile

os.environ["NPT_RUNTIME_DIR"] = tempfile.mkdtemp()  # isolate from a running demo

from fastapi.testclient import TestClient  # noqa: E402

from npt import bank, graph, steps  # noqa: E402

client = TestClient(bank.app)
PAY = {"source": "durable", "run": "r1", "invoice": "INV-1", "vendor": "V", "account": "A", "amount": 10.0}


def test_same_idempotency_key_pays_once():
    a = client.post("/v1/payments", json=PAY, headers={"Idempotency-Key": "r1:pay:INV-1"}).json()
    b = client.post("/v1/payments", json=PAY, headers={"Idempotency-Key": "r1:pay:INV-1"}).json()
    assert a["id"] == b["id"] and b["idempotent_replayed"]
    listed = client.get("/v1/payments", params={"source": "durable", "run": "r1"}).json()
    assert listed["requests"] == 2 and len(listed["payments"]) == 1


def test_no_key_pays_twice():
    p = {**PAY, "source": "naive", "run": "r2"}
    client.post("/v1/payments", json=p)
    client.post("/v1/payments", json=p)
    assert len(client.get("/v1/payments", params={"source": "naive", "run": "r2"}).json()["payments"]) == 2


def test_graph_survives_reopen_and_merge_is_idempotent(tmp_path):
    path = tmp_path / "g"
    store = graph.GraphStore(path)
    graph.seed(store)
    ctx = steps.AgentCtx("durable", "run-1", store)
    pay = {"id": "pay_1", "amount": 18450.0}
    store.query("MERGE (:Invoice {id: 'INV-1042'})")
    steps.ledger(ctx, "INV-1042", pay)
    steps.ledger(ctx, "INV-1042", pay)  # a re-run step must not double-post
    store.close()
    store = graph.GraphStore(path)  # reopen: WAL replay
    n = store.query("MATCH (:Invoice {id:'INV-1042'})-[:POSTED_AS]->(e:LedgerEntry) RETURN count(e) AS n")[0]["n"]
    assert n == 1
    shared = graph.tool_who_else_uses_account(store, "ACCT-9930-0666")
    assert shared["vendor_count"] == 2  # the planted fraud ring
    store.close()
