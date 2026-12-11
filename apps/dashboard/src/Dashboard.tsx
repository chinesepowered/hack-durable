import { useCallback, useEffect, useState } from 'react'
import { useApi, useNow } from './useApi'
import { getNickname } from './nickname'
import AgentPanel from './components/AgentPanel'
import { Banner, Controls, Header } from './components/Top'
import { EventLog, GraphCard, LedgerCard, SpendCard, VerifyCard } from './components/Panels'

export default function Dashboard() {
  const { state: s, source, connected, clockOffset, post } = useApi(500)
  const now = useNow(clockOffset, 250)
  const [toast, setToast] = useState<string | null>(null)

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  const act = useCallback(
    async (path: string, body: Record<string, unknown> = {}) => {
      try {
        await post(path, body)
      } catch (e) {
        setToast(`${path}: ${e instanceof Error ? e.message : String(e)}`)
      }
    },
    [post],
  )

  if (!s) {
    return (
      <div className="loading">
        <div className="loading-yuzu" />
        <p>Waking Yuzu up…</p>
      </div>
    )
  }

  const run = s.run
  const checks = s.verify?.checks ?? []
  const celebrate = run?.status === 'COMPLETED' && checks.length > 0 && checks.every((c) => c.ok) && s.durable.worker.alive
  // crash *episodes* of the durable worker during this run (events within 2.5 s chain together,
  // so a supervisor that logs "died" repeatedly during one outage still counts once)
  let survived = 0
  let lastCrash = -Infinity
  for (const e of s.events) {
    if (e.kind !== 'crash' || e.agent !== 'durable' || !run?.started_at || e.t < run.started_at) continue
    if (e.t - lastCrash > 2.5) survived++
    lastCrash = e.t
  }
  const onApprove = () => act('/api/approve', { approved: true, by: 'dashboard' })

  return (
    <div className={`dash ${celebrate ? 'celebrate' : ''} ${s.danger_zone?.active ? 'danger' : ''}`}>
      <Header s={s} source={source} connected={connected} survived={survived} />
      <main className="hero">
        <AgentPanel kind="durable" agent={s.durable} now={now} bonks={s.bonks.count} celebrate={!!celebrate} onApprove={onApprove} />
        <AgentPanel kind="naive" agent={s.naive} now={now} bonks={s.bonks.count} celebrate={false} onApprove={onApprove} />
      </main>
      <Banner s={s} />
      <Controls
        s={s}
        onStart={() => act('/api/runs', { invoice_id: 'INV-1042' })}
        onBonk={() => act('/api/bonk', { by: getNickname() })}
        onReset={() => act('/api/reset', {})}
      />
      <section className="panels">
        <LedgerCard s={s} />
        <SpendCard s={s} />
        <VerifyCard s={s} />
        <GraphCard s={s} />
        <EventLog events={s.events} />
      </section>
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
