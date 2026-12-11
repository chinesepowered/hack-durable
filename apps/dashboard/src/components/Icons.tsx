// Small line icons for the 9 steps (24x24, stroke = currentColor).
const PATHS: Record<string, string> = {
  ingest: 'M4 13h4l1.5 3h5L16 13h4M4 13l2.5-7h11L20 13v6H4zM12 3v7M9.5 7.5 12 10l2.5-2.5',
  extract: 'M6 3h8l4 4v14H6zM14 3v4h4M9 11h6M9 14.5h6M9 18h3.5',
  match: 'M7 8a4 4 0 1 0 0 .01M17 8a4 4 0 1 0 0 .01M12 18a4 4 0 1 0 0 .01M9.5 10.5l1.2 2.2M14.5 10.5l-1.2 2.2',
  investigate: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM15.5 15.5 20.5 20.5M8 10.5l2 2 3.5-3.5',
  approve: 'M8 11V5.5a1.5 1.5 0 0 1 3 0V10m0-.5V4a1.5 1.5 0 0 1 3 0v6m0-.5V6a1.5 1.5 0 0 1 3 0v8c0 4-2.5 7-6 7-2.6 0-4-1.2-5.5-3.5L4 13.5a1.5 1.5 0 0 1 2.4-1.8L8 13.5',
  pay: 'M3 10 12 4l9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20.5h18',
  ledger: 'M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5zM5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3M9 7.5h6M9 11h6',
  remit: 'M3 6h18v12H3zM3 6l9 7 9-7',
  verify: 'M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6zM8.5 12l2.5 2.5 4.5-5',
}

export function StepIcon({ k, size = 22 }: { k: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[k] ?? 'M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16z'} />
    </svg>
  )
}

export function YuzuIcon({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <path d="M16 7c-1-2.5-3-4-6-4 .5 3 2.5 4.5 6 4z" fill="#6cc04a" />
      <circle cx="16" cy="18" r="12" fill="#f5a524" stroke="#d9860c" strokeWidth="1.5" />
      <ellipse cx="11.5" cy="13.5" rx="3.5" ry="2.2" fill="#fff" opacity=".55" transform="rotate(-30 11.5 13.5)" />
      <rect x="15.2" y="4.5" width="1.6" height="3.5" rx=".8" fill="#7a4a1f" />
    </svg>
  )
}

export function BandAidIcon({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <g transform="rotate(-35 16 16)">
        <rect x="2" y="10" width="28" height="12" rx="6" fill="#f6d7b0" stroke="#d9ab78" />
        <rect x="11" y="11.5" width="10" height="9" rx="2" fill="#e8b685" />
      </g>
    </svg>
  )
}
