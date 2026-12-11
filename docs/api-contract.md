# Control-plane API contract (dashboard <-> control plane)

The control plane is a FastAPI app on `http://localhost:8000`. In production it also serves the built
dashboard (`apps/dashboard/dist`) at `/` and `/bonk`. In dev, Vite proxies `/api` to `:8000`.

The dashboard **polls `GET /api/state` every 500 ms** (no websockets needed).

## Step keys (fixed order, same for both agents)

| key | label |
|---|---|
| `ingest` | Receive invoice |
| `extract` | Read invoice (LLM) |
| `match` | 3-way match: PO + receipt |
| `investigate` | Fraud check (LLM + graph) |
| `approve` | Wait for human approval |
| `pay` | Pay vendor (Capybank) |
| `ledger` | Post to ledger |
| `remit` | Email remittance |
| `verify` | Verify: never paid twice |

Step `status` is one of:
- `pending` – not started
- `running` – executing now
- `waiting` – waiting for a human (only `approve`)
- `done` – completed and checkpointed in Diagrid
- `restored` – completed earlier, replayed from Diagrid history after a crash (NOT re-executed, 0 tokens)
- `retrying` – was interrupted mid-flight by a crash and is being re-executed (at-least-once activity)
- `failed`

## `GET /api/state`

```jsonc
{
  "now": 1765480000.0,
  "run": {                                   // null when no run started yet
    "id": "inv-1042-7f3a",                    // Diagrid workflow instance id (same id survives crashes)
    "invoice_id": "INV-1042",
    "vendor": "Pampas Produce Co.",
    "amount": 18450.00,
    "currency": "USD",
    "status": "RUNNING",                      // RUNNING | COMPLETED | FAILED | PENDING
    "started_at": 1765479990.0,
    "finished_at": null,
    "waiting_for_approval": false,
    "risk": {"score": 12, "level": "low", "summary": "Bank account matches vendor master; no duplicates."} // null until investigate done
  },
  "durable": {                               // the Diagrid-backed agent
    "label": "Durable agent (Diagrid)",
    "worker": {"pid": 4242, "alive": true, "restarts": 1, "down_since": null},   // down_since = epoch secs while dead
    "steps": [
      {"key": "ingest", "label": "Receive invoice", "status": "done", "detail": "INV-1042 from Pampas Produce Co.",
       "attempts": 1, "tokens": 0, "cost_usd": 0.0, "started_at": 1765479990.1, "ended_at": 1765479991.0}
      // ... one entry per step key, always all 9, in order
    ],
    "checkpoints": 4,                         // number of steps durably checkpointed (yuzus on the capybara's head)
    "tokens": 5123, "cost_usd": 0.0041,       // LLM spend for this run
    "respent_tokens": 0, "respent_usd": 0.0   // spend that happened twice because of crashes
  },
  "naive": {                                  // same agent, plain Python, no durability, no idempotency keys
    "label": "Naive agent (no durability)",
    "worker": {"pid": 4243, "alive": true, "restarts": 1, "down_since": null},
    "steps": [ /* same shape; never uses "restored" – it restarts from step 1 */ ],
    "checkpoints": 2,                         // naive agent's in-memory progress (drops to 0 on crash)
    "tokens": 9000, "cost_usd": 0.0072, "respent_tokens": 3900, "respent_usd": 0.0031
  },
  "danger_zone": {"active": true, "agent": "durable", "text": "Payment sent to bank – checkpoint not saved yet. Bonk now!"}, // or null
  "bank": {                                   // Capybank (mock bank, supports Idempotency-Key)
    "durable": {"requests": 2, "payments": [{"id": "pay_7Q2", "amount": 18450.0, "currency": "USD",
                 "vendor": "Pampas Produce Co.", "idempotency_key": "inv-1042-7f3a:pay", "created_at": 1765480001.0,
                 "replays": 1}], "total_paid": 18450.0},
    "naive":   {"requests": 2, "payments": [ /* two payments when it double-paid */ ], "total_paid": 36900.0}
  },
  "outbox": {"durable": 1, "naive": 2},       // remittance emails sent
  "verify": {                                 // null until the durable run reaches verify
    "checks": [
      {"label": "Exactly one payment for INV-1042", "ok": true},
      {"label": "Ledger balances (debits = credits)", "ok": true},
      {"label": "One remittance email", "ok": true},
      {"label": "Same Diagrid run id before and after crash", "ok": true}
    ]
  },
  "graph": {                                  // small relate subgraph around the invoice, for a mini graph view
    "nodes": [{"id": "v1", "label": "Pampas Produce Co.", "kind": "vendor", "flag": false},
              {"id": "b1", "label": "acct ••4821", "kind": "bank", "flag": true}],
              // kind: vendor | bank | invoice | po | receipt | payment | person
    "edges": [{"from": "v1", "to": "b1", "label": "PAYS_TO"}]
  },
  "bonks": {"count": 3, "recent": [{"by": "Swift Capybara", "at": 1765480000.0}]},
  "events": [                                 // newest LAST, at most 200
    {"t": 1765480000.0, "agent": "durable", "kind": "crash", "text": "Worker killed (SIGKILL) by Swift Capybara"}
    // agent: durable | naive | system | bank ;  kind: step | restored | retry | crash | restart | bank | approval | llm | verify | info
  ],
  "diagrid": {"mode": "catalyst", "project": "never-pay-twice", "app_id": "ap-agent",
              "console_url": "https://catalyst.r1.diagrid.io/"},   // mode: catalyst | local
  "nasiko": {"enabled": false, "url": null},
  "bonk_url": "http://192.168.1.20:8000/bonk"  // URL to encode in the QR code
}
```

## Actions

| method & path | body | effect |
|---|---|---|
| `POST /api/runs` | `{"invoice_id": "INV-1042"}` | start a new run on both agents; returns `{"run_id": "..."}` |
| `POST /api/approve` | `{"approved": true, "by": "dashboard"}` | approve (or reject) the payment for the current run |
| `POST /api/bonk` | `{"by": "Swift Capybara"}` | `kill -9` both workers; they come back automatically after ~3 s |
| `POST /api/reset` | `{}` | clear the demo (bank, runs) |

All return `{"ok": true, ...}` or an HTTP error with `{"detail": "..."}`.
