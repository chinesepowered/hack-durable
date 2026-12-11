import { useEffect, useId, useRef, useState } from 'react'

// Original capybara mascot ("Yuzu"), drawn from simple shapes. Side view, facing right.
// viewBox 0 0 360 440: stack of yuzus on the head, a rock ledge, and a hot spring below.

const W = 360
const H = 440
const JITTER = [0, -5, 4, -3, 5, -4, 3, -5, 2]
const yuzuPos = (i: number) => ({ x: 268 + JITTER[i % JITTER.length], y: 202 - i * 22 })

const PALETTES = {
  durable: { furTop: '#c08a55', furBottom: '#94602f', dark: '#77492a', earIn: '#e0a982', nose: '#3a2315', eye: '#22140b', blush: '#ff8a8a', blushOp: 0.38, snout: 'rgba(70,35,10,.16)' },
  naive: { furTop: '#a2a8b0', furBottom: '#7a8089', dark: '#5f656d', earIn: '#bfc4ca', nose: '#30353b', eye: '#1d2126', blush: '#c9a3a8', blushOp: 0.22, snout: 'rgba(20,25,30,.14)' },
}

const BANDAIDS = [
  { x: 148, y: 262, r: -22 },
  { x: 205, y: 306, r: 14 },
  { x: 104, y: 300, r: 28 },
  { x: 246, y: 274, r: -12 },
  { x: 178, y: 330, r: -6 },
  { x: 120, y: 262, r: 8 },
]

function Yuzu({ x, y, top, anim, delay, gid }: { x: number; y: number; top: boolean; anim: boolean; delay: number; gid: string }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className={anim ? 'yuzu-in' : undefined} style={anim ? { animationDelay: `${delay}ms` } : undefined}>
        <rect x={-1.2} y={-16} width={2.4} height={5} rx={1.2} fill="#7a4a1f" />
        {top && <path d="M1 -13.5 C 5 -21, 12 -21, 15 -16 C 10 -12.5, 5 -12, 1 -13.5 Z" fill="#62b84b" stroke="#3f8a2e" strokeWidth={0.8} />}
        <ellipse rx={14.5} ry={12.6} fill={`url(#${gid}-yuzu)`} stroke="#c47406" strokeWidth={1.4} />
        <ellipse cx={-5.5} cy={-4.6} rx={4.6} ry={2.5} fill="#fff" opacity={0.6} transform="rotate(-28 -5.5 -4.6)" />
        <circle cx={5} cy={3} r={0.9} fill="#d4870c" />
        <circle cx={-2} cy={6} r={0.8} fill="#d4870c" />
        <circle cx={8} cy={-3} r={0.8} fill="#d4870c" />
      </g>
    </g>
  )
}

function BandAid({ x, y, r }: { x: number; y: number; r: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${r})`}>
      <rect x={-14} y={-5.5} width={28} height={11} rx={5.5} fill="#f6d7b0" stroke="#d9ab78" strokeWidth={1} />
      <rect x={-5} y={-4} width={10} height={8} rx={2} fill="#e8b685" />
      <circle cx={-9.5} cy={-1.5} r={0.8} fill="#d9ab78" />
      <circle cx={-9.5} cy={1.8} r={0.8} fill="#d9ab78" />
      <circle cx={9.5} cy={-1.5} r={0.8} fill="#d9ab78" />
      <circle cx={9.5} cy={1.8} r={0.8} fill="#d9ab78" />
    </g>
  )
}

function Sparkle({ x, y, s, d }: { x: number; y: number; s: number; d: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path className="sparkle" style={{ animationDelay: `${d}ms` }} d="M0 -10 C 1.5 -2, 2 -1.5, 10 0 C 2 1.5, 1.5 2, 0 10 C -1.5 2, -2 1.5, -10 0 C -2 -1.5, -1.5 -2, 0 -10 Z" fill="#ffe08a" />
    </g>
  )
}

export interface CapybaraProps {
  variant: 'durable' | 'naive'
  checkpoints: number
  down: boolean
  bonks: number
  celebrate?: boolean
  /** naive twin: when checkpoints drop, the lost yuzus tumble off */
  dropOnLoss?: boolean
  className?: string
}

interface Drop {
  id: number
  i: number
  dx: number
  rot: number
}

export default function Capybara({ variant, checkpoints, down, bonks, celebrate, dropOnLoss, className }: CapybaraProps) {
  const gid = 'c' + useId().replace(/[^a-zA-Z0-9]/g, '')
  const p = PALETTES[variant]
  const count = Math.max(0, Math.min(9, Math.round(checkpoints)))

  // --- yuzus falling off when the (naive) stack is lost -------------------------------
  const prevCount = useRef(count)
  const [drops, setDrops] = useState<Drop[]>([])
  useEffect(() => {
    const prev = prevCount.current
    prevCount.current = count
    if (!dropOnLoss || count >= prev) return
    const fresh: Drop[] = []
    for (let i = count; i < prev; i++) fresh.push({ id: Date.now() + i, i, dx: (i % 2 ? 1 : -1) * (40 + 14 * i), rot: (i % 2 ? 1 : -1) * (160 + 30 * i) })
    setDrops((d) => [...d, ...fresh])
    setTimeout(() => setDrops((d) => d.filter((x) => !fresh.includes(x))), 1500)
  }, [count, dropOnLoss])

  // --- pop + teal glow when resurfacing -------------------------------------------------
  const prevDown = useRef(down)
  const [resurfaced, setResurfaced] = useState(0)
  useEffect(() => {
    const was = prevDown.current
    prevDown.current = down
    if (was && !down) {
      setResurfaced((n) => n + 1)
      const t = setTimeout(() => setResurfaced(0), 1800)
      return () => clearTimeout(t)
    }
  }, [down])

  // Only yuzus / band-aids added after first paint animate in (no cascade on page load).
  const yuzuFrom = useRef(count)
  const bandFrom = useRef(bonks)
  useEffect(() => {
    if (count < yuzuFrom.current) yuzuFrom.current = count
  }, [count])
  useEffect(() => {
    if (bonks < bandFrom.current) bandFrom.current = bonks
  }, [bonks])

  const eyes = down ? (
    <path d="M261 241 Q268 246 275 241" stroke={p.eye} strokeWidth={2.6} fill="none" strokeLinecap="round" />
  ) : celebrate ? (
    <path d="M261 243 Q268 234 275 243" stroke={p.eye} strokeWidth={2.8} fill="none" strokeLinecap="round" />
  ) : (
    <g>
      <ellipse cx={268} cy={240} rx={5.6} ry={6.4} fill={p.eye} />
      <circle cx={270} cy={237.6} r={1.9} fill="#fff" />
      <path d="M261 233.5 Q268 229.5 275 233.5" stroke={p.dark} strokeWidth={1.6} fill="none" strokeLinecap="round" opacity={0.7} />
    </g>
  )

  return (
    <div className={`capy ${variant} ${down ? 'is-down' : ''} ${resurfaced ? 'is-resurfaced' : ''} ${celebrate ? 'is-celebrating' : ''} ${className ?? ''}`}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${variant === 'durable' ? 'Yuzu the capybara' : 'Grey twin capybara'} with ${count} yuzus${down ? ', underwater' : ''}`}>
        <defs>
          <linearGradient id={`${gid}-fur`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={p.furTop} />
            <stop offset="1" stopColor={p.furBottom} />
          </linearGradient>
          <radialGradient id={`${gid}-yuzu`} cx="0.38" cy="0.35" r="0.75">
            <stop offset="0" stopColor="#ffd45c" />
            <stop offset="0.65" stopColor="#f5a524" />
            <stop offset="1" stopColor="#e08a0b" />
          </radialGradient>
          <linearGradient id={`${gid}-pool`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2a8fa8" />
            <stop offset="1" stopColor="#123f5a" />
          </linearGradient>
          <linearGradient id={`${gid}-flood`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#38a9c9" stopOpacity="0.62" />
            <stop offset="1" stopColor="#0d4766" stopOpacity="0.9" />
          </linearGradient>
          <radialGradient id={`${gid}-glow`} cx="0.5" cy="0.45" r="0.6">
            <stop offset="0" stopColor={variant === 'durable' ? '#f5a524' : '#9aa3ad'} stopOpacity="0.22" />
            <stop offset="1" stopColor="#000" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* backdrop glow + steam */}
        <ellipse cx={190} cy={250} rx={190} ry={200} fill={`url(#${gid}-glow)`} />
        <g className="steam" opacity={down ? 0 : 1}>
          <path d="M40 392 c -8 -12, 8 -22, 0 -34 c -8 -12, 8 -22, 0 -34" />
          <path d="M318 392 c -8 -12, 8 -22, 0 -34 c -8 -12, 8 -22, 0 -34" style={{ animationDelay: '1.3s' }} />
          <path d="M340 396 c -8 -12, 8 -22, 0 -34 c -8 -12, 8 -22, 0 -34" style={{ animationDelay: '2.4s' }} />
        </g>

        {/* rock ledge */}
        <path d="M58 376 C 58 352, 108 346, 175 347 C 246 348, 306 352, 306 376 C 306 392, 252 398, 182 398 C 112 398, 58 394, 58 376 Z" fill="#3d4456" />
        <path d="M78 362 C 110 352, 240 350, 290 362" stroke="#566079" strokeWidth={5} fill="none" strokeLinecap="round" opacity={0.7} />
        <ellipse cx={176} cy={364} rx={108} ry={9} fill="#000" opacity={0.25} />

        {/* the capybara (dunks as a group, with its stack) */}
        <g className="capy-dunk">
          <g className="capy-pop">
            {/* far legs */}
            <rect x={128} y={318} width={24} height={44} rx={11} fill={p.dark} />
            <rect x={232} y={318} width={22} height={44} rx={10} fill={p.dark} />
            {/* body */}
            <ellipse cx={170} cy={292} rx={106} ry={63} fill={`url(#${gid}-fur)`} />
            <path d="M92 262 q6 -4 12 0 M120 246 q6 -4 12 0 M150 240 q6 -4 12 0 M108 290 q6 -4 12 0" stroke={p.dark} strokeWidth={2} fill="none" strokeLinecap="round" opacity={0.35} />
            {/* near legs */}
            <rect x={94} y={320} width={27} height={46} rx={12} fill={`url(#${gid}-fur)`} />
            <rect x={202} y={320} width={27} height={46} rx={12} fill={`url(#${gid}-fur)`} />
            <path d="M96 360 h23 M204 360 h23" stroke={p.dark} strokeWidth={4} strokeLinecap="round" opacity={0.55} />
            {/* head */}
            <path d="M212 242 C 220 214, 262 206, 294 220 C 314 229, 330 246, 327 266 C 324 288, 302 297, 281 297 L 247 301 C 226 303, 207 291, 203 273 C 201 259, 205 250, 212 242 Z" fill={`url(#${gid}-fur)`} />
            <path d="M300 232 C 318 240, 330 252, 327 268 C 324 288, 304 296, 288 296 C 300 282, 304 256, 300 232 Z" fill={p.snout} />
            {/* ear */}
            <ellipse cx={231} cy={222} rx={11} ry={13.5} fill={p.dark} transform="rotate(-18 231 222)" />
            <ellipse cx={232} cy={224} rx={5.5} ry={8} fill={p.earIn} transform="rotate(-18 232 224)" />
            {/* nose + mouth */}
            <ellipse cx={318} cy={256} rx={8.5} ry={11} fill={p.nose} />
            <path d="M316 250 q4 3 0 7" stroke="#000" strokeOpacity={0.5} strokeWidth={1.6} fill="none" strokeLinecap="round" />
            <path d="M296 285 q9 6 18 -1" stroke={p.nose} strokeWidth={2.4} fill="none" strokeLinecap="round" />
            {/* cheek + eye */}
            <ellipse cx={283} cy={270} rx={down ? 13 : 10} ry={down ? 8.5 : 6} fill={p.blush} opacity={down ? p.blushOp + 0.15 : p.blushOp} />
            {eyes}
            {/* band-aids, one per bonk */}
            {BANDAIDS.slice(0, Math.min(bonks, BANDAIDS.length)).map((b, i) => (
              <g key={i} className={i >= bandFrom.current ? 'bandaid-in' : undefined}>
                <BandAid {...b} />
              </g>
            ))}
          </g>
        </g>

        {/* yuzus tumbling off (naive twin) */}
        {drops.map((d) => {
          const { x, y } = yuzuPos(d.i)
          return (
            <g key={d.id} transform={`translate(${x} ${y})`}>
              <g className="yuzu-fall" style={{ ['--dx' as string]: `${d.dx}px`, ['--rot' as string]: `${d.rot}deg` }}>
                <ellipse rx={14.5} ry={12.6} fill={`url(#${gid}-yuzu)`} stroke="#c47406" strokeWidth={1.4} />
              </g>
            </g>
          )
        })}

        {/* hot spring in front */}
        <path d="M0 386 Q 30 379 60 386 T 120 386 T 180 386 T 240 386 T 300 386 T 360 386 V 440 H 0 Z" fill={`url(#${gid}-pool)`} />
        <path d="M14 404 q14 -5 28 0 M120 414 q14 -5 28 0 M250 406 q14 -5 28 0" stroke="#7fd3e6" strokeWidth={2} fill="none" opacity={0.45} strokeLinecap="round" />

        {/* flood overlay when the worker is killed */}
        <g className="flood">
          <path d="M0 64 Q 30 54 60 64 T 120 64 T 180 64 T 240 64 T 300 64 T 360 64 V 440 H 0 Z" fill={`url(#${gid}-flood)`} />
          <path d="M0 64 Q 30 54 60 64 T 120 64 T 180 64 T 240 64 T 300 64 T 360 64" stroke="#a5e8f7" strokeWidth={2.5} fill="none" opacity={0.7} />
        </g>
        {/* yuzu stack: one per durable checkpoint. Drawn above the water so the saved state stays
            visible (in a protective air bubble) while the worker is dead. */}
        <g className="capy-dunk">
          <g className="capy-pop">
            {down && count > 0 && (
              <g className="air-bubble">
                <rect x={240} y={yuzuPos(count - 1).y - 26} width={56} height={count * 22 + 22} rx={28} />
                <path d={`M252 ${yuzuPos(count - 1).y - 12} q4 -8 12 -10`} />
              </g>
            )}
            <g className="yuzu-stack">
              {Array.from({ length: count }, (_, i) => {
                const { x, y } = yuzuPos(i)
                return <Yuzu key={i} x={x} y={y} top={i === count - 1} anim={i >= yuzuFrom.current} delay={0} gid={gid} />
              })}
            </g>
          </g>
        </g>
        {down && (
          <g className="bubbles">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <circle key={i} cx={322 + (i % 3) * 7 - 7} cy={300} r={3 + (i % 3) * 2} style={{ animationDelay: `${i * 0.35}s` }} />
            ))}
          </g>
        )}

        {celebrate && !down && (
          <g>
            <Sparkle x={228} y={60} s={1.1} d={0} />
            <Sparkle x={310} y={100} s={0.8} d={500} />
            <Sparkle x={222} y={150} s={0.7} d={900} />
            <Sparkle x={318} y={20} s={0.6} d={1300} />
          </g>
        )}
      </svg>
    </div>
  )
}
