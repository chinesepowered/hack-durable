// Built-in scripted simulation. Used when /api/state is unreachable or with ?mock=1.
// Everything is a pure function of `t` = seconds since the current run started, so any
// moment can be reproduced with ?mock=1&t=<seconds> (handy for screenshots).
//
// Script (seconds):
//   0–9    both agents ingest → extract → match → investigate
//   9–14   approve: waiting for a human (auto-approves at 14 unless clicked earlier)
//   14.6   durable pays Capybank with an idempotency key → DANGER ZONE (not checkpointed yet)
//   17     scripted bonk (kill -9) of both workers
//   17–20  both workers down; durable keeps 5 checkpoints, naive loses everything
//   20     durable resumes the SAME run: 5 steps restored, pay re-runs → bank dedupes the replay
//   20+    naive restarts from step 1, re-spends LLM tokens, pays again → double paid
//   27     durable verify goes green → COMPLETED.  ~45 s per cycle, then a new run starts.

import type { ApiState, Bonk, GraphEdge, GraphNode, LogEvent, Payment, Step, StepStatus } from './types'
import { STEP_DEFS } from './types'
import { money } from './format'

const CYCLE = 45
const T_WAIT = 9.0
const T_APPROVED = 14.0
const T_DANGER = 14.6
const T_CRASH = 17.0
const T_RESTART = 20.0
const T_COMPLETE = 27.0

const VENDOR = 'Pampas Produce Co.'
const INVOICE = 'INV-1042'
const AMOUNT = 18450
const RUN_SUFFIXES = ['7f3a', 'b21c', '9e04', 'c6d1', '42ab', 'e8f7']

type Key = (typeof STEP_DEFS)[number]['key']
interface Seg {
  key: Key
  s: number
  e: number
  mode?: 'run' | 'wait' | 'retry'
  run: string
  done: string
  tokens?: number
  cost?: number
  fail?: boolean
}

const label = (k: string) => STEP_DEFS.find((d) => d.key === k)?.label ?? k

function durableRun1(runId: string): Seg[] {
  return [
    { key: 'ingest', s: 0, e: 1.2, run: 'Receiving invoice from AP inbox…', done: `${INVOICE} from ${VENDOR}` },
    { key: 'extract', s: 1.2, e: 4.0, run: 'LLM reading PDF…', done: '6 line items · total $18,450.00', tokens: 1850, cost: 0.0015 },
    { key: 'match', s: 4.0, e: 5.6, run: 'Matching PO-7731 and receipt…', done: 'PO-7731 + GRN-5520 match (3/3)' },
    { key: 'investigate', s: 5.6, e: 9.0, run: 'LLM querying relate graph…', done: 'Risk 12/100 (low): bank acct matches master', tokens: 3273, cost: 0.0026 },
    { key: 'approve', s: T_WAIT, e: T_APPROVED, mode: 'wait', run: `Approve ${money(AMOUNT)} to ${VENDOR}?`, done: 'Approved by dashboard' },
    { key: 'pay', s: T_APPROVED, e: 999, run: `Sending ${money(AMOUNT)} · key ${runId}:pay`, done: '' },
  ]
}

function durableAfterRestart(): Seg[] {
  return [
    { key: 'pay', s: T_RESTART, e: 22.0, mode: 'retry', run: 'Re-sending with the SAME idempotency key…', done: 'Capybank deduplicated the replay → pay_7Q2' },
    { key: 'ledger', s: 22.0, e: 23.4, run: 'Posting journal entry…', done: 'JE-3391: Dr AP 18,450 / Cr Cash 18,450' },
    { key: 'remit', s: 23.4, e: 24.8, run: 'Emailing remittance…', done: 'Remittance sent to ar@pampas.example' },
    { key: 'verify', s: 24.8, e: T_COMPLETE, run: 'Checking bank, ledger and outbox…', done: '4/4 checks passed' },
  ]
}

const naiveRun1: Seg[] = [
  { key: 'ingest', s: 0, e: 1.0, run: 'Receiving invoice…', done: `${INVOICE} from ${VENDOR}` },
  { key: 'extract', s: 1.0, e: 3.6, run: 'LLM reading PDF…', done: '6 line items · total $18,450.00', tokens: 1850, cost: 0.0015 },
  { key: 'match', s: 3.6, e: 5.0, run: 'Matching…', done: 'PO + receipt match' },
  { key: 'investigate', s: 5.0, e: 8.6, run: 'LLM fraud check…', done: 'Risk 12/100 (low)', tokens: 3273, cost: 0.0026 },
  { key: 'approve', s: 8.6, e: T_APPROVED, mode: 'wait', run: 'Waiting for approval', done: 'Approved by dashboard' },
  { key: 'pay', s: T_APPROVED, e: 14.8, run: 'Paying (no idempotency key)…', done: 'Paid → pay_N81' },
  { key: 'ledger', s: 14.8, e: 15.8, run: 'Posting…', done: 'Posted JE-3390' },
  { key: 'remit', s: 15.8, e: 16.6, run: 'Emailing…', done: 'Remittance email #1 sent' },
  { key: 'verify', s: 16.6, e: 999, run: 'Verifying…', done: '' },
]

const naiveRun2: Seg[] = [
  { key: 'ingest', s: 20.0, e: 20.8, run: 'Starting over from scratch…', done: `${INVOICE} (again)` },
  { key: 'extract', s: 20.8, e: 23.0, run: 'LLM re-reading the same PDF…', done: 'Same 6 line items (paid for twice)', tokens: 1902, cost: 0.0015 },
  { key: 'match', s: 23.0, e: 24.0, run: 'Matching again…', done: 'PO + receipt match' },
  { key: 'investigate', s: 24.0, e: 26.4, run: 'LLM fraud check again…', done: 'Risk 12/100 (low)', tokens: 3311, cost: 0.0027 },
  { key: 'approve', s: 26.4, e: 27.2, run: 'Asking for approval again…', done: 'Re-approved (no memory of the first one)' },
  { key: 'pay', s: 27.2, e: 28.0, run: 'Paying again (no idempotency key)…', done: 'Paid AGAIN → pay_N95' },
  { key: 'ledger', s: 28.0, e: 28.8, run: 'Posting again…', done: 'Posted JE-3392 (duplicate)' },
  { key: 'remit', s: 28.8, e: 29.6, run: 'Emailing again…', done: 'Remittance email #2 sent' },
  { key: 'verify', s: 29.6, e: 30.6, run: 'Verifying…', done: '2 payments for INV-1042: paid twice!', fail: true },
]

function blankSteps(): Step[] {
  return STEP_DEFS.map((d) => ({
    key: d.key,
    label: d.label,
    status: 'pending' as StepStatus,
    detail: null,
    attempts: 0,
    tokens: 0,
    cost_usd: 0,
    started_at: null,
    ended_at: null,
  }))
}

function applySegs(steps: Step[], segs: Seg[], t: number, T: (x: number) => number) {
  for (const g of segs) {
    if (t < g.s) continue
    const st = steps.find((s) => s.key === g.key)!
    st.started_at = T(g.s)
    st.attempts += 1
    if (t < g.e) {
      st.status = g.mode === 'wait' ? 'waiting' : g.mode === 'retry' ? 'retrying' : 'running'
      st.detail = g.run
      st.ended_at = null
    } else {
      st.status = g.fail ? 'failed' : 'done'
      st.detail = g.done
      st.tokens = g.tokens ?? 0
      st.cost_usd = g.cost ?? 0
      st.ended_at = T(g.e)
    }
  }
}

const isDone = (s: Step) => s.status === 'done' || s.status === 'restored'

export class MockEngine {
  private t0: number
  private cycle = 0
  private idle = false
  private manualBonks: Bonk[] = []
  private extraEvents: LogEvent[] = []

  constructor(startOffset = 0) {
    this.t0 = Date.now() / 1000 - startOffset
  }

  private runId() {
    return `inv-1042-${RUN_SUFFIXES[this.cycle % RUN_SUFFIXES.length]}`
  }

  action(path: string, body: Record<string, unknown> = {}): Record<string, unknown> {
    const now = Date.now() / 1000
    const t = now - this.t0
    if (path.endsWith('/runs')) {
      if (!this.idle) this.cycle += 1
      this.idle = false
      this.t0 = now
      this.manualBonks = []
      this.extraEvents = []
      return { ok: true, run_id: this.runId() }
    }
    if (path.endsWith('/approve')) {
      if (!this.idle && t >= T_WAIT && t < T_APPROVED) this.t0 -= T_APPROVED - t
      return { ok: true }
    }
    if (path.endsWith('/bonk')) {
      const by = typeof body.by === 'string' ? body.by : 'Anonymous Capybara'
      this.manualBonks.push({ by, at: now })
      this.extraEvents.push({ t: now, agent: 'system', kind: 'info', text: `Bonk from ${by} (mock mode: the scripted crash happens at the pay step)` })
      return { ok: true, count: this.bonkCount(t) }
    }
    if (path.endsWith('/reset')) {
      this.idle = true
      this.manualBonks = []
      this.extraEvents = []
      return { ok: true }
    }
    return { ok: true }
  }

  private bonkCount(t: number) {
    return (!this.idle && t >= T_CRASH ? 1 : 0) + this.manualBonks.length
  }

  snapshot(): ApiState {
    const now = Date.now() / 1000
    if (!this.idle) {
      while (now - this.t0 >= CYCLE) {
        this.t0 += CYCLE
        this.cycle += 1
        this.manualBonks = []
        this.extraEvents = []
      }
    }
    return this.idle ? this.idleState(now) : this.stateAt(now - this.t0, now)
  }

  private base(now: number): ApiState {
    return {
      now,
      run: null,
      durable: {
        label: 'Durable agent (Diagrid)',
        worker: { pid: 4242, alive: true, restarts: 0, down_since: null },
        steps: blankSteps(),
        checkpoints: 0,
        tokens: 0,
        cost_usd: 0,
        respent_tokens: 0,
        respent_usd: 0,
      },
      naive: {
        label: 'Naive agent (no durability)',
        worker: { pid: 4243, alive: true, restarts: 0, down_since: null },
        steps: blankSteps(),
        checkpoints: 0,
        tokens: 0,
        cost_usd: 0,
        respent_tokens: 0,
        respent_usd: 0,
      },
      danger_zone: null,
      bank: {
        durable: { requests: 0, payments: [], total_paid: 0 },
        naive: { requests: 0, payments: [], total_paid: 0 },
      },
      outbox: { durable: 0, naive: 0 },
      verify: null,
      graph: { nodes: [], edges: [] },
      bonks: { count: this.manualBonks.length, recent: [...this.manualBonks] },
      events: [...this.extraEvents],
      diagrid: { mode: 'catalyst', project: 'never-pay-twice', app_id: 'ap-agent', console_url: 'https://catalyst.r1.diagrid.io/' },
      nasiko: { enabled: false, url: null },
      bonk_url: `${location.origin}/bonk`,
    }
  }

  private idleState(now: number): ApiState {
    const s = this.base(now)
    s.events.push({ t: now, agent: 'system', kind: 'info', text: 'Demo reset. Press "Start run" to pay INV-1042.' })
    return s
  }

  private stateAt(t: number, now: number): ApiState {
    const T = (x: number) => this.t0 + x
    const runId = this.runId()
    const s = this.base(now)
    const ev: LogEvent[] = []
    const log = (x: number, agent: string, kind: string, text: string) => {
      if (t >= x) ev.push({ t: T(x), agent, kind, text })
    }

    // ---------------- durable agent ----------------
    const d = s.durable
    const run1 = durableRun1(runId)
    if (t < T_RESTART) {
      applySegs(d.steps, run1, t, T)
      if (t >= T_CRASH) {
        const pay = d.steps.find((x) => x.key === 'pay')!
        pay.detail = 'In flight when the worker died (not checkpointed)'
      }
    } else {
      applySegs(d.steps, run1, T_CRASH, T)
      // replay from history: completed steps flip to "restored" one by one
      d.steps.forEach((st, i) => {
        if (st.status === 'done' && t >= T_RESTART + 0.15 * i) {
          st.status = 'restored'
        }
      })
      applySegs(d.steps, durableAfterRestart(), t, T)
      const pay = d.steps.find((x) => x.key === 'pay')!
      if (pay.status === 'retrying' || pay.status === 'done') pay.attempts = 2
    }
    for (const g of run1) if (g.e < 900) log(g.e, 'durable', g.tokens ? 'llm' : 'step', `${label(g.key)} ✓ ${g.done}${g.tokens ? ` · ${g.tokens.toLocaleString()} tokens` : ''}`)
    for (const g of durableAfterRestart()) log(g.e, 'durable', 'step', `${label(g.key)} ✓ ${g.done}`)

    d.checkpoints = d.steps.filter(isDone).length
    d.tokens = d.steps.reduce((a, x) => a + (isDone(x) ? x.tokens : 0), 0)
    d.cost_usd = d.steps.reduce((a, x) => a + (isDone(x) ? x.cost_usd : 0), 0)
    if (t >= T_CRASH && t < T_RESTART) d.worker = { pid: null, alive: false, restarts: 0, down_since: T(T_CRASH) }
    if (t >= T_RESTART) d.worker = { pid: 4318, alive: true, restarts: 1, down_since: null }

    // ---------------- naive twin ----------------
    const n = s.naive
    let naiveTokens = 0
    let naiveCost = 0
    for (const g of naiveRun1) if (t >= g.e) { naiveTokens += g.tokens ?? 0; naiveCost += g.cost ?? 0 }
    if (t < T_CRASH) {
      applySegs(n.steps, naiveRun1, t, T)
      n.checkpoints = n.steps.filter(isDone).length
    } else if (t < T_RESTART) {
      n.steps.forEach((st) => (st.detail = 'Progress lost (it was only in memory)'))
      n.checkpoints = 0
      n.worker = { pid: null, alive: false, restarts: 0, down_since: T(T_CRASH) }
    } else {
      applySegs(n.steps, naiveRun2, t, T)
      n.checkpoints = n.steps.filter((x) => x.status === 'done').length
      n.worker = { pid: 4321, alive: true, restarts: 1, down_since: null }
      for (const g of naiveRun2) if (t >= g.e && g.tokens) {
        naiveTokens += g.tokens
        naiveCost += g.cost ?? 0
        n.respent_tokens += g.tokens
        n.respent_usd += g.cost ?? 0
      }
    }
    n.tokens = naiveTokens
    n.cost_usd = naiveCost
    for (const g of naiveRun1) if (g.e < 900) log(g.e, 'naive', g.tokens ? 'llm' : 'step', `${label(g.key)} ✓ ${g.done}`)
    for (const g of naiveRun2) log(g.e, 'naive', g.fail ? 'verify' : g.tokens ? 'llm' : 'step', g.fail ? `VERIFY FAILED: ${g.done}` : `${label(g.key)} ✓ ${g.done}${g.tokens ? ` (re-spent ${g.tokens.toLocaleString()} tokens)` : ''}`)

    // ---------------- run ----------------
    s.run = {
      id: runId,
      invoice_id: INVOICE,
      vendor: VENDOR,
      amount: AMOUNT,
      currency: 'USD',
      status: t >= T_COMPLETE ? 'COMPLETED' : 'RUNNING',
      started_at: T(0),
      finished_at: t >= T_COMPLETE ? T(T_COMPLETE) : null,
      waiting_for_approval: t >= T_WAIT && t < T_APPROVED,
      risk: t >= 9.0 ? { score: 12, level: 'low', summary: 'Bank account matches vendor master; lookalike account ••9917 not used.' } : null,
    }

    s.danger_zone = t >= T_DANGER && t < T_CRASH ? { active: true, agent: 'durable', text: 'Payment sent to bank – checkpoint not saved yet. Bonk now!' } : null

    // ---------------- Capybank ----------------
    if (t >= T_DANGER) {
      const p: Payment = { id: 'pay_7Q2', amount: AMOUNT, currency: 'USD', vendor: VENDOR, idempotency_key: `${runId}:pay`, created_at: T(T_DANGER), replays: t >= 20.8 ? 1 : 0 }
      s.bank.durable = { requests: t >= 20.8 ? 2 : 1, payments: [p], total_paid: AMOUNT }
    }
    const np: Payment[] = []
    if (t >= 14.4) np.push({ id: 'pay_N81', amount: AMOUNT, currency: 'USD', vendor: VENDOR, idempotency_key: null, created_at: T(14.4) })
    if (t >= 27.6) np.push({ id: 'pay_N95', amount: AMOUNT, currency: 'USD', vendor: VENDOR, idempotency_key: null, created_at: T(27.6) })
    s.bank.naive = { requests: np.length, payments: np, total_paid: AMOUNT * np.length }
    s.outbox = { durable: t >= 24.8 ? 1 : 0, naive: (t >= 16.6 ? 1 : 0) + (t >= 29.6 ? 1 : 0) }

    // ---------------- verify ----------------
    if (t >= 24.8) {
      const all = [
        { label: `Exactly one payment for ${INVOICE}`, ok: true },
        { label: 'Ledger balances (debits = credits)', ok: true },
        { label: 'One remittance email', ok: true },
        { label: 'Same Diagrid run id before and after crash', ok: true },
      ]
      const shown = Math.max(0, Math.min(4, Math.floor((t - 25.1) / 0.45) + 1))
      s.verify = { checks: all.slice(0, shown) }
    }

    // ---------------- relate graph ----------------
    const nodes: GraphNode[] = []
    const edges: GraphEdge[] = []
    if (t >= 1.2) {
      nodes.push({ id: 'i1', label: INVOICE, kind: 'invoice', flag: false }, { id: 'v1', label: VENDOR, kind: 'vendor', flag: false })
      edges.push({ from: 'i1', to: 'v1', label: 'BILLED_BY' })
    }
    if (t >= 5.6) {
      nodes.push({ id: 'p1', label: 'PO-7731', kind: 'po', flag: false }, { id: 'r1', label: 'GRN-5520', kind: 'receipt', flag: false })
      edges.push({ from: 'i1', to: 'p1', label: 'MATCHES' }, { from: 'p1', to: 'r1', label: 'RECEIVED' })
    }
    if (t >= 7.2) {
      nodes.push({ id: 'b1', label: 'acct ••4821', kind: 'bank', flag: false }, { id: 'b2', label: 'acct ••9917', kind: 'bank', flag: true })
      edges.push({ from: 'v1', to: 'b1', label: 'PAYS_TO' }, { from: 'b2', to: 'v1', label: 'CLAIMS' })
    }
    if (t >= T_APPROVED) {
      nodes.push({ id: 'u1', label: 'Dana (AP lead)', kind: 'person', flag: false })
      edges.push({ from: 'u1', to: 'i1', label: 'APPROVED' })
    }
    if (t >= T_DANGER) {
      nodes.push({ id: 'pay1', label: 'pay_7Q2', kind: 'payment', flag: false })
      edges.push({ from: 'pay1', to: 'b1', label: 'SENT_TO' }, { from: 'i1', to: 'pay1', label: 'SETTLED_BY' })
    }
    s.graph = { nodes, edges }

    // ---------------- bonks + events ----------------
    const bonks: Bonk[] = t >= T_CRASH ? [{ by: 'Swift Capybara', at: T(T_CRASH) }] : []
    bonks.push(...this.manualBonks)
    s.bonks = { count: bonks.length, recent: bonks }

    log(0, 'system', 'info', `Run ${runId} started for ${INVOICE} · ${VENDOR} · ${money(AMOUNT)}`)
    log(T_WAIT, 'durable', 'approval', `Waiting for human approval: ${money(AMOUNT)} to ${VENDOR}`)
    log(T_APPROVED, 'system', 'approval', 'Payment approved by dashboard')
    log(14.4, 'bank', 'bank', 'naive → POST /payments (no idempotency key) → pay_N81 created')
    log(T_DANGER, 'bank', 'bank', `durable → POST /payments · Idempotency-Key ${runId}:pay → pay_7Q2 created`)
    log(T_DANGER + 0.01, 'system', 'info', 'DANGER ZONE: money sent, checkpoint not saved yet')
    log(T_CRASH, 'durable', 'crash', 'Worker killed (SIGKILL) by Swift Capybara')
    log(T_CRASH + 0.01, 'naive', 'crash', 'Worker killed (SIGKILL): in-memory progress lost')
    log(T_RESTART, 'durable', 'restart', `Worker back (pid 4318): resuming SAME run ${runId} from Diagrid history`)
    log(T_RESTART + 0.01, 'naive', 'restart', 'Worker back (pid 4321): starting over from step 1')
    log(T_RESTART + 0.8, 'durable', 'restored', '5 steps restored from history, 0 tokens re-spent')
    log(T_RESTART + 0.85, 'durable', 'retry', 'pay was in flight → re-running with the same idempotency key')
    log(20.8, 'bank', 'bank', `durable → replay of ${runId}:pay → returned pay_7Q2 (deduplicated)`)
    log(T_COMPLETE, 'durable', 'verify', 'Verified: 1 payment, ledger balanced, 1 email, same run id')
    log(T_COMPLETE + 0.01, 'system', 'info', `Run ${runId} COMPLETED: paid once`)
    log(27.6, 'bank', 'bank', 'naive → POST /payments (no key) → pay_N95 created: DUPLICATE')
    s.events = [...ev, ...this.extraEvents].sort((a, b) => a.t - b.t).slice(-200)
    return s
  }
}
