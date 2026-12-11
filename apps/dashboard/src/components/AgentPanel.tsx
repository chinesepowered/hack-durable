import { useState } from 'react'
import type { AgentState, Step } from '../types'
import { int, mmss, usd } from '../format'
import Capybara from './Capybara'
import { StepIcon } from './Icons'

const CHIP: Record<string, string> = {
  pending: 'pending',
  running: 'running',
  waiting: 'waiting for you',
  done: '✓ done',
  restored: '↺ restored from history, not re-run',
  retrying: '⟳ re-running after crash',
  failed: '✕ failed',
}
const CHIP_SHORT: Record<string, string> = { ...CHIP, restored: '↺ restored', retrying: '⟳ re-running', waiting: 'waiting' }

function StepRow({ step, compact, onApprove, frozen }: { step: Step; compact: boolean; onApprove: () => Promise<void>; frozen: boolean }) {
  const [busy, setBusy] = useState(false)
  const chip = (compact ? CHIP_SHORT : CHIP)[step.status] ?? step.status
  const showCost = step.tokens > 0
  return (
    <li className={`step st-${step.status} ${frozen && (step.status === 'running' || step.status === 'retrying') ? 'frozen' : ''}`}>
      <div className="step-icon">
        <StepIcon k={step.key} size={compact ? 18 : 22} />
      </div>
      <div className="step-main">
        <div className="step-row1">
          <span className="step-label">{step.label}</span>
          <span className="chip">{chip}</span>
          {step.status === 'waiting' && (
            <button
              className="btn btn-approve"
              disabled={busy || frozen}
              onClick={async () => {
                setBusy(true)
                try {
                  await onApprove()
                } finally {
                  setBusy(false)
                }
              }}
            >
              {busy ? 'Approving…' : compact ? 'Approve' : 'Approve payment'}
            </button>
          )}
        </div>
        {(step.detail || showCost) && (
          <div className="step-row2">
            <span className="step-detail">{step.detail}</span>
            {showCost && (
              <span className="step-cost">
                {int(step.tokens)} tok · {usd(step.cost_usd)}
                {step.status === 'restored' && <b className="zero"> · 0 re-spent</b>}
              </span>
            )}
          </div>
        )}
      </div>
    </li>
  )
}

export function WorkerPill({ agent, now, kind }: { agent: AgentState; now: number; kind: 'durable' | 'naive' }) {
  const w = agent.worker
  if (!w.alive) {
    const held = w.down_since ? now - w.down_since : 0
    return (
      <div className="worker down" role="status">
        <span className="dot" />
        <b>DOWN</b>
        <span className="sep">·</span>
        {kind === 'durable' && (
          <>
            <span>killed (kill -9)</span>
            <span className="sep">·</span>
          </>
        )}
        <span className="breath">breath held {mmss(held)}</span>
        {kind === 'naive' && <span className="lost">progress lost</span>}
      </div>
    )
  }
  return (
    <div className="worker up" role="status">
      <span className="dot" />
      <b>alive</b>
      <span className="sep">·</span>
      <span>
        pid <span className="mono">{w.pid ?? '—'}</span>
      </span>
      <span className="sep">·</span>
      <span>
        {w.restarts} restart{w.restarts === 1 ? '' : 's'}
      </span>
    </div>
  )
}

interface Props {
  kind: 'durable' | 'naive'
  agent: AgentState
  now: number
  bonks: number
  celebrate: boolean
  onApprove: () => Promise<void>
}

export default function AgentPanel({ kind, agent, now, bonks, celebrate, onApprove }: Props) {
  const compact = kind === 'naive'
  const down = !agent.worker.alive
  const held = down && agent.worker.down_since ? now - agent.worker.down_since : 0
  const cps = Math.min(9, agent.checkpoints)
  return (
    <section className={`card agent agent-${kind} ${down ? 'is-down' : ''}`}>
      <header className="agent-head">
        <div className="agent-title">
          <h2>{kind === 'durable' ? 'Durable agent' : 'Naive twin'}</h2>
          <span className="agent-sub">{kind === 'durable' ? 'Diagrid workflow · every step checkpointed' : 'plain Python · no durability, no idempotency key'}</span>
        </div>
        <WorkerPill agent={agent} now={now} kind={kind} />
      </header>
      <div className="agent-body">
        <div className="scene">
          <Capybara variant={kind} checkpoints={cps} down={down} bonks={bonks} celebrate={celebrate} dropOnLoss={kind === 'naive'} />
          {down && (
            <div className="breath-bubble">
              <span className="bb-k">{kind === 'durable' ? 'Yuzu is holding its breath' : 'twin is underwater'}</span>
              <span className="bb-v">{mmss(held)}</span>
            </div>
          )}
          {celebrate && kind === 'durable' && (
            <div className="paid-badge">
              <span className="pb-check">✓</span>
              <span>
                Paid once.
                <br />
                Verified.
              </span>
            </div>
          )}
          <div className="scene-caption">
            <b>{cps}</b>/9 {kind === 'durable' ? 'steps checkpointed in Diagrid' : 'steps, in memory only'}
          </div>
        </div>
        <ol className="timeline">
          {agent.steps.map((s) => (
            <StepRow key={s.key} step={s} compact={compact} onApprove={onApprove} frozen={down} />
          ))}
        </ol>
      </div>
    </section>
  )
}
