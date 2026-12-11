import { useMemo, useRef } from 'react'
import type { ApiState, BankSide, GraphEdge, GraphNode, LogEvent } from '../types'
import { clock, int, money, truncMid, usd } from '../format'

// ----------------------------------------------------------------------------- Capybank
function BankTable({ side, kind }: { side: BankSide; kind: 'durable' | 'naive' }) {
  const n = side.payments.length
  const replays = side.payments.reduce((a, p) => a + (p.replays ?? 0), 0)
  const dedup = Math.max(replays, side.requests - n, 0)
  const double = n > 1
  const times = n === 2 ? 'DOUBLE PAID' : n === 3 ? 'TRIPLE PAID' : `PAID ${n}×`
  const cur = side.payments[0]?.currency ?? 'USD'
  return (
    <div className={`bank-side ${double ? 'bad' : ''}`}>
      <div className="bank-head">
        <span className={`tag tag-${kind}`}>{kind === 'durable' ? 'durable' : 'naive'}</span>
        <span className="bank-sum">
          <span className="nowrap">
            {side.requests} request{side.requests === 1 ? '' : 's'} → <b>{n} payment{n === 1 ? '' : 's'}</b>
          </span>{' '}
          {dedup > 0 && kind === 'durable' && <em className="dedup">({dedup} replay{dedup === 1 ? '' : 's'} deduplicated)</em>}
        </span>
      </div>
      {n === 0 ? (
        <div className="bank-empty">no payments yet</div>
      ) : (
        <table className="mini">
          <tbody>
            {side.payments.map((p, i) => (
              <tr key={`${p.id}-${i}`}>
                <td className="mono">{p.id}</td>
                <td className="num">{money(p.amount, p.currency)}</td>
                <td className="mono key" title={p.idempotency_key ?? 'no idempotency key'}>
                  {p.idempotency_key ? truncMid(p.idempotency_key, 20) : <span className="nokey">no key</span>}
                  {(p.replays ?? 0) > 0 && <span className="replay">↺{p.replays}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {double && (
        <div className="double-paid">
          {times} {money(side.total_paid, cur)}
        </div>
      )}
    </div>
  )
}

export function LedgerCard({ s }: { s: ApiState }) {
  return (
    <section className="card panel p-ledger">
      <h3>Capybank ledger</h3>
      <BankTable side={s.bank.durable} kind="durable" />
      <BankTable side={s.bank.naive} kind="naive" />
    </section>
  )
}

// ----------------------------------------------------------------------------- LLM spend
export function SpendCard({ s }: { s: ApiState }) {
  const rows = [
    { k: 'durable' as const, a: s.durable },
    { k: 'naive' as const, a: s.naive },
  ]
  return (
    <section className="card panel p-spend">
      <h3>LLM spend</h3>
      {rows.map(({ k, a }) => (
        <div key={k} className={`spend-row ${k}`}>
          <span className={`tag tag-${k}`}>{k}</span>
          <div className="spend-nums">
            <div>
              <span className="big">{int(a.tokens)}</span> <span className="unit">tokens</span>
              <span className="dollars">{usd(a.cost_usd)}</span>
            </div>
            <div className={`respent ${a.respent_usd > 0 || a.respent_tokens > 0 ? 'bad' : 'good'}`}>
              re-spent after crash: <b>{usd(a.respent_usd)}</b>
              {a.respent_tokens > 0 && <span> ({int(a.respent_tokens)} tok)</span>}
            </div>
          </div>
        </div>
      ))}
    </section>
  )
}

// ----------------------------------------------------------------------------- Verify
export function VerifyCard({ s }: { s: ApiState }) {
  const checks = s.verify?.checks ?? []
  const allOk = checks.length > 0 && checks.every((c) => c.ok)
  return (
    <section className={`card panel p-verify ${allOk && s.run?.status === 'COMPLETED' ? 'all-ok' : ''}`}>
      <h3>Verify</h3>
      {checks.length === 0 ? (
        <div className="placeholder">{s.verify ? 'verifying…' : 'waiting for run to finish'}</div>
      ) : (
        <ul className="checks">
          {checks.map((c, i) => (
            <li key={i} className={c.ok ? 'ok' : 'bad'}>
              <span className="mark">{c.ok ? '✓' : '✕'}</span>
              <span>{c.label}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// ----------------------------------------------------------------------------- Graph
const GW = 360
const GH = 200
const KIND_GLYPH: Record<string, string> = { vendor: 'V', bank: '$', invoice: 'INV', po: 'PO', receipt: 'GR', payment: 'PAY', person: '◉' }

type Pos = { x: number; y: number }

function layout(nodes: GraphNode[], edges: GraphEdge[], prev: Map<string, Pos>): Map<string, Pos> {
  const N = nodes.length
  const out = new Map<string, Pos>()
  if (!N) return out
  const idx = new Map(nodes.map((n, i) => [n.id, i]))
  const E = edges.map((e) => [idx.get(e.from), idx.get(e.to)] as const).filter((e): e is readonly [number, number] => e[0] != null && e[1] != null)
  const pos: Pos[] = nodes.map((n, i) => {
    const p = prev.get(n.id)
    if (p) return { ...p }
    // new node: start next to a neighbour that already has a position, else on a circle
    const nb = E.find(([a, b]) => (a === i && prev.has(nodes[b].id)) || (b === i && prev.has(nodes[a].id)))
    if (nb) {
      const o = prev.get(nodes[nb[0] === i ? nb[1] : nb[0]].id)!
      return { x: o.x + 30 * Math.cos(i * 2.4), y: o.y + 30 * Math.sin(i * 2.4) }
    }
    const a = (i / N) * Math.PI * 2 - Math.PI / 2
    return { x: GW / 2 + (GW / 3) * Math.cos(a), y: GH / 2 + (GH / 3) * Math.sin(a) }
  })
  const k = Math.sqrt((GW * GH) / N) * 0.8
  let temp = prev.size ? GW / 14 : GW / 6
  const PADY = 22
  const halfW = nodes.map((n) => Math.max(16, Math.min(n.label.length, 18) * 3.2) + 3)
  for (let it = 0; it < 220; it++) {
    const disp = pos.map(() => ({ x: 0, y: 0 }))
    for (let i = 0; i < N; i++)
      for (let j = i + 1; j < N; j++) {
        const dx = pos[i].x - pos[j].x
        const dy = (pos[i].y - pos[j].y) * 1.6
        const d = Math.max(1, Math.hypot(dx, dy))
        const f = (k * k) / d
        disp[i].x += (dx / d) * f
        disp[i].y += (dy / d) * f
        disp[j].x -= (dx / d) * f
        disp[j].y -= (dy / d) * f
      }
    for (const [a, b] of E) {
      const dx = pos[a].x - pos[b].x
      const dy = pos[a].y - pos[b].y
      const d = Math.max(1, Math.hypot(dx, dy))
      const f = (d * d) / k
      disp[a].x -= (dx / d) * f
      disp[a].y -= (dy / d) * f
      disp[b].x += (dx / d) * f
      disp[b].y += (dy / d) * f
    }
    for (let i = 0; i < N; i++) {
      disp[i].x -= (pos[i].x - GW / 2) * 0.12
      disp[i].y -= (pos[i].y - GH / 2) * 0.25
      const d = Math.max(0.01, Math.hypot(disp[i].x, disp[i].y))
      pos[i].x = Math.min(GW - halfW[i], Math.max(halfW[i], pos[i].x + (disp[i].x / d) * Math.min(d, temp)))
      pos[i].y = Math.min(GH - PADY - 6, Math.max(PADY, pos[i].y + (disp[i].y / d) * Math.min(d, temp)))
    }
    temp = Math.max(0.4, temp * 0.97)
  }
  nodes.forEach((n, i) => out.set(n.id, pos[i]))
  return out
}

export function GraphCard({ s }: { s: ApiState }) {
  const { nodes, edges } = s.graph
  const prev = useRef(new Map<string, Pos>())
  const sig = JSON.stringify([nodes.map((n) => n.id), edges.map((e) => [e.from, e.to])])
  const pos = useMemo(() => {
    const p = layout(nodes, edges, prev.current)
    prev.current = p
    return p
  }, [sig])
  const risk = s.run?.risk
  const flagged = nodes.filter((n) => n.flag).length
  return (
    <section className="card panel p-graph">
      <h3>
        Graph memory <span className="h-sub">(relate)</span>
        {risk && <span className={`risk risk-${risk.level}`}>risk {risk.score} · {risk.level}</span>}
      </h3>
      {nodes.length === 0 ? (
        <div className="placeholder">graph appears as the agent investigates</div>
      ) : (
        <svg className="graph" viewBox={`0 0 ${GW} ${GH}`} preserveAspectRatio="xMidYMid meet">
          {edges.map((e, i) => {
            const a = pos.get(e.from)
            const b = pos.get(e.to)
            if (!a || !b) return null
            const bad = nodes.find((n) => n.id === e.from)?.flag || nodes.find((n) => n.id === e.to)?.flag
            return (
              <g key={i} className={`edge ${bad ? 'flag' : ''}`}>
                <title>{e.label}</title>
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
                {bad && (
                  <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 4}>
                    {e.label}
                  </text>
                )}
              </g>
            )
          })}
          {nodes.map((n) => {
            const p = pos.get(n.id)
            if (!p) return null
            const glyph = KIND_GLYPH[n.kind] ?? n.kind.slice(0, 2).toUpperCase()
            return (
              <g key={n.id} className={`node k-${n.kind} ${n.flag ? 'flag' : ''}`} transform={`translate(${p.x} ${p.y})`}>
                <title>{`${n.kind}: ${n.label}${n.flag ? ' (flagged)' : ''}`}</title>
                <circle r={n.kind === 'invoice' ? 15 : 12.5} />
                <text className="glyph" y={3.5}>
                  {glyph}
                </text>
                <text className="nlabel" y={n.kind === 'invoice' ? 28 : 25}>
                  {truncMid(n.label, 18)}
                </text>
              </g>
            )
          })}
        </svg>
      )}
      {flagged > 0 && <div className="graph-foot">{flagged} flagged node{flagged === 1 ? '' : 's'} checked by the fraud step</div>}
    </section>
  )
}

// ----------------------------------------------------------------------------- Event log
export function EventLog({ events }: { events: LogEvent[] }) {
  // newest first; identical lines (e.g. a supervisor logging the same death every 200 ms) collapse into one row
  const last: (LogEvent & { n: number })[] = []
  const seen = new Map<string, LogEvent & { n: number }>()
  for (let i = events.length - 1; i >= 0 && last.length < 12; i--) {
    const e = events[i]
    const key = `${e.agent}|${e.kind}|${e.text}`
    const prev = seen.get(key)
    if (prev) prev.n++
    else {
      const row = { ...e, n: 1 }
      seen.set(key, row)
      last.push(row)
    }
  }
  return (
    <section className="card panel p-log">
      <h3>Event log</h3>
      {last.length === 0 ? (
        <div className="placeholder">no events yet</div>
      ) : (
        <ol className="log">
          {last.map((e, i) => (
            <li key={`${e.t}-${i}-${e.text.length}-${e.n}`} className={`ev a-${e.agent} k-${e.kind}`}>
              <span className="ev-t mono">{clock(e.t)}</span>
              <span className={`tag tag-${e.agent}`}>{e.agent}</span>
              <span className="ev-text">{e.text}</span>
              {e.n > 1 && <span className="ev-n">×{e.n}</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
