import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import type { ApiState } from '../types'
import { money } from '../format'
import type { Source } from '../useApi'
import { BandAidIcon, YuzuIcon } from './Icons'

export function Header({ s, source, connected, survived }: { s: ApiState; source: Source; connected: boolean; survived: number }) {
  const run = s.run
  const catalyst = s.diagrid.mode === 'catalyst'
  return (
    <header className="topbar">
      <div className="brand">
        <YuzuIcon size={40} />
        <div>
          <h1>Never Pay Twice</h1>
          <p>the crash-proof accounts-payable agent</p>
        </div>
      </div>
      <div className="runinfo">
        {run ? (
          <>
            <div className="ri">
              <span className="k">run id</span>
              <span className="v mono">{run.id}</span>
              {survived > 0 && <span className="same-id">same id after {survived} crash{survived === 1 ? '' : 'es'}</span>}
            </div>
            <div className="ri">
              <span className="k">invoice</span>
              <span className="v">{run.invoice_id}</span>
            </div>
            <div className="ri">
              <span className="k">vendor</span>
              <span className="v">{run.vendor}</span>
            </div>
            <div className="ri">
              <span className="k">amount</span>
              <span className="v amt">{run.amount != null ? money(run.amount, run.currency) : '—'}</span>
            </div>
            <span className={`run-status rs-${run.status.toLowerCase()}`}>{run.status}</span>
          </>
        ) : (
          <div className="ri">
            <span className="k">run</span>
            <span className="v dim">no run yet</span>
          </div>
        )}
        <div className="badges">
          <a className={`badge ${catalyst ? 'b-cloud' : 'b-local'}`} href={s.diagrid.console_url || undefined} target="_blank" rel="noreferrer">
            <span className="bdot" /> {catalyst ? 'Diagrid Cloud' : 'local Dapr'}
          </a>
          {s.nasiko.enabled && (
            <a className="badge b-nasiko" href={s.nasiko.url || undefined} target="_blank" rel="noreferrer">
              <span className="bdot" /> Nasiko
            </a>
          )}
          {source === 'mock' && <span className="badge b-mock">MOCK DATA</span>}
          {source === 'live' && !connected && <span className="badge b-warn">reconnecting…</span>}
        </div>
      </div>
    </header>
  )
}

export type Tone = 'idle' | 'calm' | 'danger' | 'down' | 'restored' | 'success' | 'fail'

export function narrative(s: ApiState): { tone: Tone; text: string } {
  const run = s.run
  const d = s.durable
  if (s.danger_zone?.active) return { tone: 'danger', text: s.danger_zone.text || 'Danger zone: bonk now!' }
  if (!d.worker.alive) return { tone: 'down', text: 'Worker killed with kill -9. Yuzu is holding its breath: every checkpoint is safe in Diagrid.' }
  if (!run) return { tone: 'idle', text: 'Ready. Press “Start run” to pay invoice INV-1042, then bonk the agent whenever you like.' }
  const checks = s.verify?.checks ?? []
  if (run.status === 'COMPLETED' && checks.length > 0 && checks.every((c) => c.ok))
    return { tone: 'success', text: `Paid once. Verified. Run ${run.id} finished with the same id it started with.` }
  if (run.status === 'FAILED') return { tone: 'fail', text: `Run ${run.id} failed.` }
  const restored = d.steps.filter((x) => x.status === 'restored').length
  const retrying = d.steps.find((x) => x.status === 'retrying')
  if (retrying)
    return { tone: 'restored', text: `Resumed the SAME run ${run.id}: ${restored} step${restored === 1 ? '' : 's'} restored from history, “${retrying.label}” re-running safely.` }
  if (run.waiting_for_approval || d.steps.some((x) => x.status === 'waiting'))
    return { tone: 'calm', text: `Waiting for a human: approve ${run.amount != null ? money(run.amount, run.currency) : 'the payment'} to ${run.vendor}${run.vendor.endsWith('.') ? '' : '.'}` }
  const cur = d.steps.find((x) => x.status === 'running')
  if (restored > 0) return { tone: 'restored', text: `Resumed the SAME run ${run.id}: ${restored} steps restored from history, 0 tokens re-spent.${cur ? ` Now: ${cur.label}.` : ''}` }
  if (cur) return { tone: 'calm', text: `Durable agent: ${cur.label}…` }
  return { tone: 'calm', text: run.status === 'COMPLETED' ? 'Run completed.' : 'Working…' }
}

export function Banner({ s }: { s: ApiState }) {
  const { tone, text } = narrative(s)
  const icon = { idle: '●', calm: '●', danger: '⚠', down: '◌', restored: '↺', success: '✓', fail: '✕' }[tone]
  return (
    <div className={`banner tone-${tone}`} role="status" aria-live="polite">
      <span className="banner-icon">{icon}</span>
      {tone === 'danger' && <b className="banner-tag">DANGER ZONE</b>}
      <span className="banner-text">{text}</span>
    </div>
  )
}

function QR({ text }: { text: string }) {
  const [svg, setSvg] = useState('')
  useEffect(() => {
    let alive = true
    QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b1326ff', light: '#ffffffff' } })
      .then((x) => alive && setSvg(x))
      .catch(() => alive && setSvg(''))
    return () => {
      alive = false
    }
  }, [text])
  return <div className="qr" aria-label={`QR code for ${text}`} dangerouslySetInnerHTML={{ __html: svg }} />
}

interface ControlsProps {
  s: ApiState
  onStart: () => Promise<void>
  onBonk: () => Promise<void>
  onReset: () => Promise<void>
}

export function Controls({ s, onStart, onBonk, onReset }: ControlsProps) {
  const [bonking, setBonking] = useState(false)
  const [starting, setStarting] = useState(false)
  const running = s.run?.status === 'RUNNING'
  const last = [...s.bonks.recent].sort((a, b) => b.at - a.at)[0]
  return (
    <section className="controls card">
      <div className="ctl-run">
        <button
          className="btn btn-start"
          disabled={running || starting}
          onClick={async () => {
            setStarting(true)
            try {
              await onStart()
            } finally {
              setStarting(false)
            }
          }}
        >
          ▶ {starting ? 'Starting…' : 'Start run'}
        </button>
        <span className="ctl-hint">{running ? 'run in progress' : 'invoice INV-1042'}</span>
        <button className="link-reset" onClick={() => void onReset()}>
          Reset demo
        </button>
      </div>

      <div className="ctl-bonk">
        <button
          className={`bonk-btn ${bonking ? 'squish' : ''}`}
          onClick={async () => {
            setBonking(true)
            try {
              await onBonk()
            } finally {
              setTimeout(() => setBonking(false), 350)
            }
          }}
        >
          <span className="bonk-word">BONK</span>
          <span className="bonk-sub">kill -9</span>
        </button>
        <div className="bonk-explain">
          <b>Crash the agent any time.</b>
          <span>Both workers get SIGKILL and come back in ~3 s.</span>
        </div>
      </div>

      <div className="ctl-qr">
        <QR text={s.bonk_url} />
        <div className="qr-text">
          <b>Bonk it from your phone</b>
          <span className="mono">{s.bonk_url.replace(/^https?:\/\//, '')}</span>
        </div>
      </div>

      <div className="ctl-count">
        <BandAidIcon size={34} />
        <div>
          <div className="count-num">
            {s.bonks.count} <span>bonk{s.bonks.count === 1 ? '' : 's'}</span>
          </div>
          <div className="count-last">{last ? <>last: <b>{last.by}</b></> : 'nobody yet'}</div>
        </div>
      </div>
    </section>
  )
}
