import { useCallback, useEffect, useRef, useState } from 'react'
import { MockEngine } from './mock'
import { normalizeState, type ApiState } from './types'

const params = new URLSearchParams(location.search)
/** ?mock=1 forces the built-in simulation; ?t=<secs> starts the mock script at that offset. */
export const FORCE_MOCK = params.get('mock') === '1'
const MOCK_T = Number(params.get('t') ?? '0') || 0

let engine: MockEngine | null = null
const mock = () => (engine ??= new MockEngine(MOCK_T))

export type Source = 'live' | 'mock'

async function fetchState(timeoutMs: number): Promise<ApiState> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch('/api/state', { cache: 'no-store', signal: ctl.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (!(res.headers.get('content-type') ?? '').includes('json')) throw new Error('not json')
    return normalizeState(await res.json())
  } finally {
    clearTimeout(timer)
  }
}

export interface Api {
  state: ApiState | null
  source: Source
  /** false while the live backend is temporarily unreachable (we keep showing the last state) */
  connected: boolean
  /** server clock minus client clock, in seconds */
  clockOffset: number
  post: (path: string, body?: Record<string, unknown>) => Promise<Record<string, unknown>>
}

/**
 * Polls GET /api/state. If the backend has never answered (or ?mock=1), runs the scripted
 * simulation instead and keeps probing the real API every 5 s. Once live data has been seen we
 * never silently switch to fake data: we keep the last real state and flag "reconnecting".
 */
export function useApi(intervalMs = 500): Api {
  const [state, setState] = useState<ApiState | null>(null)
  const [source, setSource] = useState<Source>(FORCE_MOCK ? 'mock' : 'live')
  const [connected, setConnected] = useState(true)
  const [clockOffset, setClockOffset] = useState(0)
  const sourceRef = useRef<Source>(source)
  const everLive = useRef(false)
  const inFlight = useRef(false)
  const lastProbe = useRef(0)

  const applyLive = useCallback((s: ApiState) => {
    everLive.current = true
    sourceRef.current = 'live'
    setSource('live')
    setConnected(true)
    setClockOffset(s.now - Date.now() / 1000)
    setState(s)
  }, [])

  const poll = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    try {
      if (sourceRef.current === 'mock') {
        setClockOffset(0)
        setState(mock().snapshot())
        if (!FORCE_MOCK && Date.now() - lastProbe.current > 5000) {
          lastProbe.current = Date.now()
          const live = await fetchState(1200).catch(() => null)
          if (live) applyLive(live)
        }
        return
      }
      applyLive(await fetchState(1500))
    } catch {
      if (!everLive.current) {
        sourceRef.current = 'mock'
        setSource('mock')
        lastProbe.current = Date.now()
        setState(mock().snapshot())
      } else {
        setConnected(false)
      }
    } finally {
      inFlight.current = false
    }
  }, [applyLive])

  useEffect(() => {
    void poll()
    const id = setInterval(() => void poll(), intervalMs)
    return () => clearInterval(id)
  }, [poll, intervalMs])

  const post = useCallback(
    async (path: string, body: Record<string, unknown> = {}) => {
      if (sourceRef.current === 'mock') {
        const r = mock().action(path, body)
        setState(mock().snapshot())
        return r
      }
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `HTTP ${res.status}`)
      setTimeout(() => void poll(), 60)
      return data
    },
    [poll],
  )

  return { state, source, connected, clockOffset, post }
}

/** Re-renders every `ms` and returns the current (server-corrected) epoch seconds. */
export function useNow(clockOffset: number, ms = 250): number {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), ms)
    return () => clearInterval(id)
  }, [ms])
  return now + clockOffset
}
