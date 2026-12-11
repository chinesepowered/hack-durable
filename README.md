# Never Pay Twice 🍊🦫

**The crash-proof accounts-payable agent. Kill it at any moment and it still pays every invoice exactly once.**

Never Pay Twice is an AI accounts-payable agent. It reads a vendor invoice and matches it against the purchase order and goods receipt. A fraud-analyst LLM then investigates the vendor graph. After a human approves, it pays the vendor, posts the ledger entry, emails the remittance and verifies the result. Every step is a durable [Diagrid](https://www.diagrid.io) workflow activity, so you can `kill -9` the agent anywhere and the **same run** resumes from saved state. That includes the worst moment: after the bank accepted the money, but before the step was checkpointed. Next to it runs a naive twin, the same agent without durability, which restarts from scratch and **pays the vendor twice**. Anyone in the room can crash both from their phone: scan the QR code and hit **BONK**.

**🎬 Demo video: [youtube.com/watch?v=Mo2jEP3e-sA](https://www.youtube.com/watch?v=Mo2jEP3e-sA)** (3 min, narrated and captioned: a real run on Diagrid Cloud, a real `kill -9` mid-payment, and multi-agent recovery through Nasiko. Also in the repo as [`video/never-pay-twice-demo.mp4`](video/never-pay-twice-demo.mp4).)

[![Watch the Never Pay Twice demo](docs/video-thumbnail.png)](https://www.youtube.com/watch?v=Mo2jEP3e-sA)

**Quick start** (full instructions in [Run it](#run-it)):

```bash
cp .env.example .env && ./scripts/setup-diagrid.sh >> .env   # add your OpenAI key to .env
uv sync && pnpm build && uv run npt-control                   # open http://localhost:8000
```

![Dashboard after a kill -9: five steps restored from Diagrid history, the payment re-running safely](docs/screenshots/04-restored-from-diagrid-history.png)

---

## Who it's for

**Maya runs accounts payable at a resort group.** Her team pays about 3,000 vendor invoices a month, and she wants an AI agent to do it end to end: read the invoice, match it, check it for fraud, get her approval, pay, and reconcile. What stops her is trust. If the agent crashes at the wrong second, it pays a vendor twice.

**What one failed run costs:**

| | Cost of a crash in the payment window (measured in our demo) |
|---|---|
| 💸 Money | The whole invoice is paid twice: **$18,450** for one $18,450 invoice. Getting it back depends on the vendor. |
| ⏱️ Time | Hours of clawback work: contact the vendor, reverse the payment, re-reconcile the ledger. The agent also redoes every step and re-spends its LLM tokens (2,082 extra tokens in our run). |
| ⚖️ Risk | An audit finding, with no reliable record of what the agent actually did. |
| 📈 At scale | At just **1 crash per 1,000 runs**, 3,000 invoices a month averaging about $18k put **about $54,000 a month** at risk of double payment. |

Never Pay Twice makes that number zero: the same run always finishes, and a payment is never sent twice.

## The problem

AI agents are moving from chat into back-office work that **moves money**: accounts payable, refunds, payroll, procurement. In production, every long-running process gets interrupted: deploys, out-of-memory kills, node evictions, flaky networks. Most agents today keep their progress in memory, so after a crash they start over. For a chatbot that's annoying. For an AP agent it means:

| What a restart repeats | What it costs |
|---|---|
| The payment step | **The vendor is paid twice.** Duplicate payments are a well-known leak in AP, and recovering them is slow and manual. |
| Emails, ledger postings, tickets | Duplicate side effects that someone has to find and reverse. |
| Every LLM call made before the crash | You pay for the same tokens again, and long agent runs are expensive. |

Hardest of all: if a crash lands **after the bank accepted the payment but before the agent recorded it**, simply resuming isn't enough. The agent can't know whether the money left.

## Our solution

1. **Every step is a durable workflow activity on Diagrid.** Diagrid records each step's result in the workflow's event-sourced history before the next step starts. A restarted worker *replays* finished steps from history, with no re-execution and no new tokens, and only re-runs the one step that was in flight.
2. **The agent loop itself is durable.** The fraud check is an LLM tool loop where every model turn and every tool call is its own activity, so a crash mid-investigation loses at most one turn.
3. **Every side effect is retry-safe.** The payment and the remittance email carry an `Idempotency-Key` derived from the Diagrid run ID. Graph writes use `MERGE` keyed on the run. The one step that can re-run, the one in flight at the crash, is therefore harmless: the bank recognises the key and returns the original payment.
4. **Memory survives too.** Vendors, bank accounts, POs, receipts, findings, decisions, payments and ledger live in **relate**, an embedded graph database. Its write-ahead log replays after `kill -9`.
5. **Humans stay in the loop durably.** Approval is a workflow external event. The run can wait for hours, survive crashes while it waits, and continue when the decision arrives.

### The crash test, step by step

| Moment | Durable agent (Diagrid) | Naive twin |
|---|---|---|
| Steps 1-5 complete (ingest → LLM extract → 3-way match → LLM fraud agent → human approval) | ✅ checkpointed in Diagrid | ✅ in memory |
| Bank accepts the $18,450 payment: **💥 BONK (`kill -9` on both workers)** | killed mid-step | killed mid-step |
| Worker restarts 3 s later | Reads its Diagrid history: **5 steps restored, 0 tokens**; only `pay` re-runs | Starts again at step 1 |
| Payment retried | Same `Idempotency-Key`, so the bank returns the **original payment** | New request, so it **pays again** |
| Result | **1 payment**, ledger balanced, 1 email, same run ID, and a **signed, tamper-evident Diagrid history** exported and verified; every check passes | **2 payments ($36,900 for an $18,450 invoice)**, LLM tokens re-spent, verify fails, no audit trail |

You can bonk it **any number of times, at any step**, including while it waits for approval. It always finishes the same run correctly.

| 💥 The danger zone: money sent, checkpoint not saved | 🫧 BONK: both workers `kill -9`'d, Yuzu holds her breath |
|---|---|
| ![danger zone](docs/screenshots/02-danger-zone.png) | ![crashed](docs/screenshots/03-crashed.png) |
| ✅ **Same run, paid once, verified** (incl. the signed Diagrid history) | ❌ The naive twin started over and **double paid** |
| ![paid once](docs/screenshots/05-paid-once-verified.png) | ![naive double paid](docs/screenshots/06-naive-double-paid.png) |

A real signed receipt from the recorded run is in [`docs/receipts/`](docs/receipts/). Check it yourself with `diagrid workflow archive print <file>`.

---

## Project milestones met

| Milestone | How we show it |
|---|---|
| **Crash recovery:** interrupted after 2+ completed steps, the same run resumes and finishes correctly | `kill -9` lands after **5 completed steps**, inside the payment. The same Diagrid run ID resumes from history, and every verify check passes, including the signed history. |
| **Pause and resume** | The run **pauses for Maya's approval**, an external event (`wait_for_external_event("approval")` in [`npt/workflow.py`](npt/workflow.py)), and the same run resumes when it arrives. The pause survives crashes too: Diagrid stores the event even while the worker is down. |
| **Multi-agent recovery through Nasiko** | Nasiko dispatched run `inv-1042-8de4` to our agent over A2A and routed every model call through its LLM router. We killed our agent with `kill -9` mid-payment while Nasiko's request waited. The same Diagrid run recovered, paid once, and handed Nasiko the completed task (Nasiko session `ses_bc1b404952534955b465ac250346ac60`). |
| **Public repo with run instructions** | This repository, with the quick start at the top and full steps in [Run it](#run-it). |
| **Business value** | A named user, Maya, and the measured cost of one failed run: [Who it's for](#who-its-for). |

## Sponsors used

| Sponsor | What we use it for | Where |
|---|---|---|
| **Diagrid** (Diagrid Cloud) | The durable execution engine. The agent is a Dapr workflow running on Diagrid Cloud: 12 activities, a retry policy, a human-approval external event, a durable LLM tool loop, and the workflow history API to show what was restored after a crash. **Workflow history signing** gives every finished run a tamper-evident receipt, which we export and verify automatically. Project and App ID were created with the Diagrid CLI. | [`npt/workflow.py`](npt/workflow.py), [`npt/worker.py`](npt/worker.py), [`npt/control.py`](npt/control.py) |
| **relate** (by Neo4j) | The agent's graph memory: vendor master data, bank accounts, POs, goods receipts, invoices, fraud findings, approvals, payments and ledger. The fraud agent's tools are Cypher queries over this graph. Writes are crash-safe (`full` durability, WAL replay) and idempotent (`MERGE` keyed on the run). | [`npt/graph.py`](npt/graph.py), [`npt/steps.py`](npt/steps.py) |
| **Nasiko** | The agent's control plane: `never-pay-twice` is registered in Nasiko's agent registry with an LLM-router config (`luna`, i.e. openai/gpt-6-luna). It's an A2A agent (agent card plus `message/send`) that Nasiko can dispatch runs to. With routing on, every model call of the run goes through Nasiko's router, attributed to the dispatching flow, including the calls made after a crash. | [`npt/nasiko.py`](npt/nasiko.py), [`npt/llm.py`](npt/llm.py), [`npt/control.py`](npt/control.py) (`/a2a`), [`AgentCard.json`](AgentCard.json) |

### Proof from the sponsors' consoles

| Diagrid console | Nasiko console |
|---|---|
| ![Diagrid console: the ap_invoice_workflow step graph and its completed runs](docs/screenshots/08-diagrid-console-workflow.png) | ![Nasiko LLM router: the luna config assigned to the Never Pay Twice agent](docs/screenshots/09-nasiko-agent-luna-config.png) |
| Project `npt-signed`, Workflows → `ap-agent` → `ap_invoice_workflow`: the workflow's step graph and its completed runs on Diagrid Cloud. The top run, `inv-1042-bdcc`, is the one recorded in the demo video. | Nasiko's LLM router: the `luna` config (`openai · gpt-6-luna`, paid with our own key `NPT_OPENAI_KEY`) assigned to the **Never Pay Twice** agent. |

---

## Architecture

```mermaid
flowchart LR
    subgraph People
        J[Audience phones<br/>/bonk page]
        D[Dashboard<br/>React + Vite]
    end

    subgraph Local["Your laptop"]
        C["Control plane (FastAPI)<br/>supervisor · BONK = kill -9 · auto-restart"]
        W["Durable worker<br/>Dapr Workflow SDK"]
        N["Naive twin<br/>plain Python loop"]
        R[("relate graph store<br/>embedded · WAL")]
        RN[("relate store<br/>(naive copy)")]
        B["Capybank (sandbox bank)<br/>Idempotency-Key dedup"]
    end

    subgraph Cloud
        DG["Diagrid Cloud<br/>workflow engine + history"]
        LLM["OpenAI gpt-6-luna"]
        NA["Nasiko<br/>registry · A2A dispatch · LLM router · TokenOps"]
    end

    J -- "POST /api/bonk" --> C
    D -- "poll /api/state, start, approve" --> C
    C -- "spawn / SIGKILL / restart" --> W
    C -- "spawn / SIGKILL / restart" --> N
    C -- "schedule run, raise 'approval', read history" --> DG
    DG <-- "work items: activities + replay" --> W
    W --> R
    N --> RN
    W -- "pay + remit, key = run id" --> B
    N -- "pay + remit, no key" --> B
    W -- "LLM calls" --> LLM
    N -- "LLM calls" --> LLM
    NA -. "A2A message/send (traceparent)" .-> C
    W -. "NASIKO_ROUTER=1: model calls via router, same flow" .-> NA
```

**The workflow (`ap_invoice_workflow`), one Diagrid instance per invoice:**

```mermaid
flowchart LR
    A[act_ingest] --> B["act_extract<br/>(LLM, JSON)"] --> C["act_match<br/>(Cypher)"] --> D{"durable LLM tool loop<br/>act_llm_turn ⇄ act_graph_tool"}
    D --> E[act_record_risk] --> F[act_request_approval] --> G(("wait_for_external_event<br/>'approval'")) --> H[act_record_decision]
    H --> P["act_pay<br/>Idempotency-Key = run:pay:invoice"] --> L["act_ledger<br/>(MERGE)"] --> M["act_remit<br/>Idempotency-Key"] --> V[act_verify]
```

---

## Diagrid in detail

**Setup.** [`scripts/setup-diagrid.sh`](scripts/setup-diagrid.sh) creates the project (`diagrid project create never-pay-twice`, which includes a Diagrid-managed workflow store) and the App ID (`diagrid appid create ap-agent`). It prints the four values the worker needs: `DAPR_APP_ID`, `DAPR_GRPC_ENDPOINT`, `DAPR_HTTP_ENDPOINT` and `DAPR_API_TOKEN`. There's no sidecar to run: the worker connects straight to Diagrid Cloud.

**The workflow** ([`npt/workflow.py`](npt/workflow.py)) is a Dapr workflow with 12 registered activities. Each activity returns plain JSON, which Diagrid stores in the run's history:

```python
doc = yield call(act_ingest, {})
ex = yield call(act_extract, {"text": doc["text"]})                    # LLM, recorded once
m = yield call(act_match, {"fields": ex["fields"]})
for turn in range(6):                                                    # durable agent loop
    t = yield call(act_llm_turn, {"messages": messages, "turn": turn})   # each model turn = 1 activity
    ...
    res = yield call(act_graph_tool, {"name": tc["name"], ...})          # each tool call = 1 activity
yield call(act_request_approval, {...})
decision = yield ctx.wait_for_external_event("approval")                # human in the loop
payment = yield call(act_pay, {"fields": fields})                       # idempotency key = run id
```

**What happens on `kill -9`:**
1. The worker process dies. Diagrid still holds the run's event-sourced history: which activities were scheduled and which completed, with their results.
2. The supervisor restarts the worker (like a Kubernetes restart policy). It reconnects with the same App ID.
3. The control plane calls the **workflow history API** (`DaprWorkflowClient.get_workflow_history`), and the dashboard immediately shows, for example, *"39 events, 5 finished steps restored without re-running; in flight: act_pay"*.
4. Diagrid re-delivers the in-flight `act_pay`. The orchestrator replays: finished activities return their recorded results instantly, with no LLM calls and no tokens.
5. `act_pay` runs again with the **same** `Idempotency-Key` (`<run id>:pay:<invoice>`), so the bank returns the original payment. Then ledger, remittance and verify run, and the run completes under its original instance ID.

Activities have a `RetryPolicy` (exponential backoff) for transient bank or LLM errors. An approval raised while the worker is down is stored by Diagrid and delivered when the worker returns.

**Tamper-evident receipts.** The project was created with `--enable-workflow-history-signing`, so Diagrid cryptographically signs the run's history as it executes. When a run completes, the control plane exports it as a signed archive and verifies the signatures:

```bash
diagrid workflow archive export <run-id> --id ap-agent --project npt-signed --out receipt.json
diagrid workflow archive verify receipt.json --project npt-signed
# Archive verified · instance: inv-1042-bdcc · events: 51 · signatures: 17 · identity: verified
```

The result appears as a verify check on the dashboard. For accounts payable this is the real prize: an auditor can check, offline, the exact sequence of steps that ran, including the crash and the single deduplicated payment. They don't have to trust our logs.

## relate in detail

relate is the agent's long-term memory and system of record for the run. [`npt/graph.py`](npt/graph.py) seeds a small AP world. The demo invoice comes from a legitimate vendor. A planted **fraud ring** (two brand-new look-alike vendors paid into the same offshore account) is waiting for the fraud agent to find, for example with `INV-1043`:

```mermaid
flowchart LR
    V1[Vendor: Pampas Produce Co.] -- PAYS_TO --> B1[(ACCT-0047-4821)]
    V4[Vendor: Pampass Produce Ltd<br/>created 2026-11-28] -- PAYS_TO --> B9[(ACCT-9930-0666)]
    V5[Vendor: Onsen Supplies Co<br/>created 2026-11-29] -- PAYS_TO --> B9
    PO[PurchaseOrder PO-7781] -- FOR_VENDOR --> V1
    GR[GoodsReceipt GR-5521] -- RECEIVES --> PO
    I[Invoice INV-1042] -- BILLS --> PO
    I -- HAS_FINDING --> F[Finding]
    I -- DECIDED_BY --> DE[Decision]
    I -- PAID_BY --> P[Payment]
    I -- POSTED_AS --> L[LedgerEntry]
    RUN[Run] -- PROCESSES --> I
```

- **The fraud agent's tools are Cypher.** `vendor_profile` (with look-alike name detection), `who_else_uses_account` and `invoices_for_po` query the graph:
  ```cypher
  MATCH (b:BankAccount {id: $acct})<-[p:PAYS_TO]-(v:Vendor)
  RETURN v.name AS vendor, v.created_at AS vendor_created, p.since AS since
  ```
- **Crash-safe.** Each process owns one writable directory store and runs every statement on one dedicated thread (relate connections are thread-affine). Under relate's default `full` durability, a commit returns only after its WAL record is synced. When `kill -9` hits the worker in the middle of the run, the next open replays the WAL and loses no acknowledged write.
- **Idempotent.** The durable agent writes with `MERGE` keyed on the run (`<run>:<invoice>:ledger`), so a re-run step can't double-post. The naive twin uses `CREATE` like most hand-rolled code, and its ledger ends up with two entries.
- **Read beside the writer.** The dashboard's graph panel opens the same store `read_only=True` while the worker holds the writer lock.

## Nasiko in detail

**Demonstrated live:** Nasiko dispatched *"Pay invoice INV-1042"* to our agent over A2A (run `inv-1042-8de4`). Every model call went through Nasiko's LLM router. We killed the agent with `kill -9` during the payment while Nasiko's request was still waiting. The same Diagrid run recovered, paid once, and Nasiko received the completed task, with the Diagrid run ID as the A2A task ID, in Nasiko session `ses_bc1b404952534955b465ac250346ac60`.

- **Registered agent and LLM config.** [`scripts/setup-nasiko.sh`](scripts/setup-nasiko.sh) registers `never-pay-twice` in Nasiko's agent registry and creates the LLM-router config `luna` (provider `openai`, model `gpt-6-luna`, key stored as an encrypted Nasiko secret), then attaches it to the agent (`nasiko llm-config attach never-pay-twice luna`). We did this on Nasiko Cloud.
- **A2A agent.** The control plane serves an agent card at `/.well-known/agent-card.json` and an A2A JSON-RPC `message/send` endpoint at `/a2a`. Nasiko (or `nasiko chat`) can send *"Pay invoice INV-1042"*, and the agent replies when the durable run has finished, with the verify checks.
- **One trace across a crash.** Nasiko authorizes and attributes every routed model call by the W3C `traceparent` of the flow that dispatched the agent. We store that `traceparent` in the **Diagrid workflow input**, which is part of the durable history. With `NASIKO_ROUTER=1`, every LLM call goes to Nasiko's router with the agent's identity token and a child span of that flow ([`npt/nasiko.py`](npt/nasiko.py), [`npt/llm.py`](npt/llm.py)). Calls made after a `kill -9` therefore land in the same flow and session in TokenOps, and the cost of the run is one number, not two.
- **Never blocks a payment.** If Nasiko refuses a call (flow ended, token expired), the agent falls back to the provider directly and labels the call `via direct`: observability must never stop a payment run.

---

## Run it

**Prerequisites:** Python 3.12+ with [uv](https://docs.astral.sh/uv/), Node 22 with [pnpm](https://pnpm.io), the [Diagrid CLI](https://docs.diagrid.io/getting-started/local-installation/), and an OpenAI-compatible API key.

```bash
cp .env.example .env                 # add your OpenAI key
./scripts/setup-diagrid.sh >> .env   # Diagrid project + App ID -> DAPR_* values
uv sync                              # Python deps
pnpm build                           # dashboard -> apps/dashboard/dist
uv run npt-control                   # http://localhost:8000  (starts bank + both workers)
```

**Demo script:**
1. Click **Start run**. Watch both agents read invoice INV-1042, match it, and run the fraud check over the graph.
2. Click **Approve payment**.
3. When the amber banner says *"Payment sent to bank, checkpoint not saved yet"*, hit **BONK** (or let the audience do it: the QR code opens `/bonk` on their phones).
4. Watch Yuzu the capybara hold her breath, resurface 3 s later with all her yuzus, and finish the **same run**: one payment, every verify check green. The naive twin starts over and double-pays.

Useful knobs: `NPT_STEP_DELAY` (pacing), `NPT_DANGER_ZONE_SECONDS`, `NPT_RESTART_DELAY`, `NPT_PUBLIC_URL` (for the QR code). Try `INV-1043` to watch the fraud agent catch the look-alike vendor ring.

**Re-record the demo video:** `uv run python video/tts.py && node video/record.cjs && uv run python video/mux.py` (needs the stack running).

## Project layout

```
npt/                 Python package (uv)
  workflow.py        Diagrid workflow: 12 activities, durable LLM tool loop, approval event
  worker.py          the durable worker process (the one we kill -9)
  naive.py           the naive twin: same steps, no durability, no idempotency keys
  steps.py           the AP work shared by both agents (extract, match, fraud check, pay, ledger, ...)
  graph.py           relate store, seed data, fraud-check Cypher tools
  llm.py             OpenAI-compatible client (+ Nasiko router with fallback)
  nasiko.py          Nasiko flow / token / router helpers
  bank.py            Capybank: sandbox bank with Idempotency-Key support
  control.py         control plane: API, supervisor, BONK, Diagrid client, A2A endpoint
apps/dashboard/      React + Vite dashboard and /bonk phone page (pnpm)
data/invoices/       INV-1042 (legit) and INV-1043 (fraud ring)
scripts/             Diagrid and Nasiko setup
video/               narration, slides, recorder and the final demo video
docs/                API contract, screenshots
```

## Why it matters

Every company pays invoices. AP automation is one of the first places agents are being trusted with real money, and also one of the places where "just retry it" is most dangerous. Never Pay Twice shows the pattern that makes it safe: **durable steps (Diagrid) + crash-safe memory (relate) + retry-safe side effects + an agent platform that can govern and account for it (Nasiko)**. The same skeleton fits refunds, payroll, procurement, claims payouts and any other agent whose actions can't be undone.

*Mascot: Yuzu the capybara 🦫🍊. Every checkpointed step stacks a yuzu on her head, and a crash just dunks her in the hot spring.*
