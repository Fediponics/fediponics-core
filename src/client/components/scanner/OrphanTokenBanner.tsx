import { useState } from 'react'

// Amber warning lifted from TokenStorageSection so it can live at the top of
// the bot scanner page regardless of whether the storage panel is open.
// Renders nothing when count is 0, so callers can drop it in unconditionally.
export function OrphanTokenBanner({ count, onClear }: { count: number; onClear: () => void | Promise<void> }) {
  const [clearing, setClearing] = useState(false)
  if (count <= 0) return null
  const handleClick = async () => {
    setClearing(true)
    try { await onClear() } finally { setClearing(false) }
  }
  return (
    <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
      <svg className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M5.07 19h13.86c1.54 0 2.5-1.67 1.73-3L13.73 4a2 2 0 00-3.46 0L3.34 16c-.77 1.33.19 3 1.73 3z" />
      </svg>
      <div className="flex-1 min-w-0">
        <p className="text-xs font-medium text-amber-900">
          {count} stored token{count === 1 ? '' : 's'} from prior sessions detected
        </p>
        <p className="text-xs text-amber-800 mt-0.5">
          Ephemeral mode is enabled but old tokens haven't been cleared — usually because a previous session expired without an explicit logout.
        </p>
      </div>
      <button
        onClick={handleClick}
        disabled={clearing}
        className="px-2.5 py-1 text-xs bg-amber-600 text-white rounded-lg hover:bg-amber-700 disabled:opacity-50 flex-shrink-0"
      >
        {clearing ? 'Removing…' : 'Remove'}
      </button>
    </div>
  )
}
