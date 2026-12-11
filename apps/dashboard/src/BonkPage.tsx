import { useState } from 'react'
import { useApi, useNow } from './useApi'
import { getNickname, rerollNickname } from './nickname'
import { mmss } from './format'
import Capybara from './components/Capybara'

export default function BonkPage() {
  const { state: s, source, clockOffset, post } = useApi(1000)
  const now = useNow(clockOffset, 250)
  const [name, setName] = useState(getNickname)
  const [phase, setPhase] = useState<'idle' | 'sending' | 'done' | 'error'>('idle')
  const [err, setErr] = useState('')
  const [mine, setMine] = useState(0)
  const [pressKey, setPressKey] = useState(0)

  const down = s ? !s.durable.worker.alive : false
  const held = down && s?.durable.worker.down_since ? now - s.durable.worker.down_since : 0

  async function bonk() {
    if (phase === 'sending') return
    setPhase('sending')
    setPressKey((k) => k + 1)
    if (navigator.vibrate) navigator.vibrate(60)
    try {
      await post('/api/bonk', { by: name })
      setMine((m) => m + 1)
      setPhase('done')
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setPhase('error')
    }
  }

  return (
    <div className="bonk-page">
      <header className="bp-head">
        <h1>Bonk the agent</h1>
        <p>
          You are <b>{name}</b>{' '}
          <button className="link-reset" onClick={() => setName(rerollNickname())}>
            new name
          </button>
        </p>
      </header>

      <div className="bp-capy">
        <Capybara variant="durable" checkpoints={s?.durable.checkpoints ?? 0} down={down} bonks={s?.bonks.count ?? 0} />
      </div>

      <button key={pressKey} className={`bp-button ${pressKey ? 'pressed' : ''}`} onClick={bonk} disabled={phase === 'sending'} aria-label="Bonk: kill -9 the agent">
        <span>BONK</span>
        <small>kill -9</small>
      </button>

      <div className="bp-status" aria-live="polite">
        {phase === 'done' && <p className="bp-ok">Bonked! The agent will be fine.</p>}
        {phase === 'error' && <p className="bp-err">Couldn’t reach the agent ({err}). Try again!</p>}
        {phase === 'sending' && <p>Bonking…</p>}
        {phase === 'idle' && <p className="dim">Tap to kill -9 the agent. It resumes the same run.</p>}
        {down ? (
          <p className="bp-down">Yuzu is underwater, holding its breath {mmss(held)}</p>
        ) : (
          s && <p className="dim">Yuzu is up · {s.durable.checkpoints}/9 yuzus stacked</p>
        )}
      </div>

      <div className="bp-count">
        <span className="n">{s?.bonks.count ?? '—'}</span>
        <span>total bonks{mine > 0 ? ` · ${mine} from you` : ''}</span>
      </div>
      {source === 'mock' && <p className="bp-mock">mock mode: simulated agent</p>}
    </div>
  )
}
