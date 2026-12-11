// Types for GET /api/state. Source of truth: docs/api-contract.md

export const STEP_DEFS = [
  { key: 'ingest', label: 'Receive invoice' },
  { key: 'extract', label: 'Read invoice (LLM)' },
  { key: 'match', label: '3-way match: PO + receipt' },
  { key: 'investigate', label: 'Fraud check (LLM + graph)' },
  { key: 'approve', label: 'Wait for human approval' },
  { key: 'pay', label: 'Pay vendor (Capybank)' },
  { key: 'ledger', label: 'Post to ledger' },
  { key: 'remit', label: 'Email remittance' },
  { key: 'verify', label: 'Verify: never paid twice' },
] as const

export type StepKey = (typeof STEP_DEFS)[number]['key']
export type StepStatus = 'pending' | 'running' | 'waiting' | 'done' | 'restored' | 'retrying' | 'failed'

export interface Step {
  key: string
  label: string
  status: StepStatus
  detail: string | null
  attempts: number
  tokens: number
  cost_usd: number
  started_at: number | null
  ended_at: number | null
}

export interface Worker {
  pid: number | null
  alive: boolean
  restarts: number
  down_since: number | null
}

export interface AgentState {
  label: string
  worker: Worker
  steps: Step[]
  checkpoints: number
  tokens: number
  cost_usd: number
  respent_tokens: number
  respent_usd: number
}

export interface Risk {
  score: number
  level: string
  summary: string
}

export type RunStatus = 'RUNNING' | 'COMPLETED' | 'FAILED' | 'PENDING'

export interface Run {
  id: string
  invoice_id: string
  vendor: string
  /** null until the invoice has been read */
  amount: number | null
  currency: string
  status: RunStatus | string
  started_at: number | null
  finished_at: number | null
  waiting_for_approval: boolean
  risk: Risk | null
}

export interface Payment {
  id: string
  amount: number
  currency: string
  vendor: string
  idempotency_key: string | null
  created_at: number
  replays?: number
}

export interface BankSide {
  requests: number
  payments: Payment[]
  total_paid: number
}

export interface DangerZone {
  active: boolean
  agent: string
  text: string
}

export interface VerifyCheck {
  label: string
  ok: boolean
}

export type NodeKind = 'vendor' | 'bank' | 'invoice' | 'po' | 'receipt' | 'payment' | 'person'

export interface GraphNode {
  id: string
  label: string
  kind: NodeKind | string
  flag: boolean
}

export interface GraphEdge {
  from: string
  to: string
  label: string
}

export interface Bonk {
  by: string
  at: number
}

export type AgentName = 'durable' | 'naive' | 'system' | 'bank'

export interface LogEvent {
  t: number
  agent: AgentName | string
  kind: string
  text: string
}

export interface ApiState {
  now: number
  run: Run | null
  durable: AgentState
  naive: AgentState
  danger_zone: DangerZone | null
  bank: { durable: BankSide; naive: BankSide }
  outbox: { durable: number; naive: number }
  verify: { checks: VerifyCheck[] } | null
  graph: { nodes: GraphNode[]; edges: GraphEdge[] }
  bonks: { count: number; recent: Bonk[] }
  events: LogEvent[]
  diagrid: { mode: string; project?: string; app_id?: string; console_url?: string }
  nasiko: { enabled: boolean; url: string | null }
  bonk_url: string
}

// ---------------------------------------------------------------------------
// Defensive normalisation: the backend is built in parallel, so never let a
// missing/null field crash the live demo. Everything below fills safe defaults.
// ---------------------------------------------------------------------------

const num = (v: any, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const str = (v: any, d = ''): string => (typeof v === 'string' ? v : v == null ? d : String(v))
const arr = <T,>(v: any): T[] => (Array.isArray(v) ? v : [])

const STATUSES: StepStatus[] = ['pending', 'running', 'waiting', 'done', 'restored', 'retrying', 'failed']

function normSteps(raw: any): Step[] {
  const list = arr<any>(raw)
  const byKey = new Map<string, any>()
  for (const s of list) if (s && s.key) byKey.set(String(s.key), s)
  const steps: Step[] = STEP_DEFS.map((d) => {
    const s = byKey.get(d.key) ?? {}
    const status = STATUSES.includes(s.status) ? (s.status as StepStatus) : 'pending'
    return {
      key: d.key,
      label: str(s.label, d.label) || d.label,
      status,
      detail: s.detail == null ? null : str(s.detail),
      attempts: num(s.attempts),
      tokens: num(s.tokens),
      cost_usd: num(s.cost_usd),
      started_at: s.started_at == null ? null : num(s.started_at),
      ended_at: s.ended_at == null ? null : num(s.ended_at),
    }
  })
  // keep any extra unknown steps the backend might add, after the 9 known ones
  for (const s of list) {
    if (s && s.key && !STEP_DEFS.some((d) => d.key === s.key)) {
      steps.push({
        key: str(s.key),
        label: str(s.label, str(s.key)),
        status: STATUSES.includes(s.status) ? s.status : 'pending',
        detail: s.detail == null ? null : str(s.detail),
        attempts: num(s.attempts),
        tokens: num(s.tokens),
        cost_usd: num(s.cost_usd),
        started_at: null,
        ended_at: null,
      })
    }
  }
  return steps
}

function normAgent(raw: any, label: string): AgentState {
  const a = raw ?? {}
  const w = a.worker ?? {}
  return {
    label: str(a.label, label) || label,
    worker: {
      pid: w.pid == null ? null : num(w.pid),
      alive: w.alive !== false,
      restarts: num(w.restarts),
      down_since: w.down_since == null ? null : num(w.down_since),
    },
    steps: normSteps(a.steps),
    checkpoints: num(a.checkpoints),
    tokens: num(a.tokens),
    cost_usd: num(a.cost_usd),
    respent_tokens: num(a.respent_tokens),
    respent_usd: num(a.respent_usd),
  }
}

function normBank(raw: any): BankSide {
  const b = raw ?? {}
  return {
    requests: num(b.requests),
    payments: arr<any>(b.payments).map((p) => ({
      id: str(p?.id, '?'),
      amount: num(p?.amount),
      currency: str(p?.currency, 'USD'),
      vendor: str(p?.vendor),
      idempotency_key: p?.idempotency_key == null ? null : str(p.idempotency_key),
      created_at: num(p?.created_at),
      replays: num(p?.replays),
    })),
    total_paid: num(b.total_paid),
  }
}

export function normalizeState(raw: any): ApiState {
  const r = raw ?? {}
  const run = r.run
    ? {
        id: str(r.run.id, '—'),
        invoice_id: str(r.run.invoice_id, '—'),
        vendor: str(r.run.vendor, '—'),
        amount: r.run.amount == null ? null : num(r.run.amount),
        currency: str(r.run.currency, 'USD'),
        status: str(r.run.status, 'PENDING'),
        started_at: r.run.started_at == null ? null : num(r.run.started_at),
        finished_at: r.run.finished_at == null ? null : num(r.run.finished_at),
        waiting_for_approval: !!r.run.waiting_for_approval,
        risk: r.run.risk
          ? { score: num(r.run.risk.score), level: str(r.run.risk.level, 'low'), summary: str(r.run.risk.summary) }
          : null,
      }
    : null
  const dz = r.danger_zone
  return {
    now: num(r.now, Date.now() / 1000),
    run,
    durable: normAgent(r.durable, 'Durable agent (Diagrid)'),
    naive: normAgent(r.naive, 'Naive agent (no durability)'),
    danger_zone: dz && dz.active ? { active: true, agent: str(dz.agent, 'durable'), text: str(dz.text) } : null,
    bank: { durable: normBank(r.bank?.durable), naive: normBank(r.bank?.naive) },
    outbox: { durable: num(r.outbox?.durable), naive: num(r.outbox?.naive) },
    verify: r.verify
      ? { checks: arr<any>(r.verify.checks).map((c) => ({ label: str(c?.label), ok: !!c?.ok })) }
      : null,
    graph: {
      nodes: arr<any>(r.graph?.nodes)
        .filter((n) => n && n.id != null)
        .map((n) => ({ id: str(n.id), label: str(n.label, str(n.id)), kind: str(n.kind, 'vendor'), flag: !!n.flag })),
      edges: arr<any>(r.graph?.edges)
        .filter((e) => e && e.from != null && e.to != null)
        .map((e) => ({ from: str(e.from), to: str(e.to), label: str(e.label) })),
    },
    bonks: {
      count: num(r.bonks?.count),
      recent: arr<any>(r.bonks?.recent).map((b) => ({ by: str(b?.by, 'someone'), at: num(b?.at) })),
    },
    events: arr<any>(r.events).map((e) => ({
      t: num(e?.t),
      agent: str(e?.agent, 'system'),
      kind: str(e?.kind, 'info'),
      text: str(e?.text),
    })),
    diagrid: {
      mode: str(r.diagrid?.mode, 'local'),
      project: r.diagrid?.project ?? undefined,
      app_id: r.diagrid?.app_id ?? undefined,
      console_url: r.diagrid?.console_url ?? undefined,
    },
    nasiko: { enabled: !!r.nasiko?.enabled, url: r.nasiko?.url ?? null },
    bonk_url: str(r.bonk_url) || `${location.origin}/bonk`,
  }
}
