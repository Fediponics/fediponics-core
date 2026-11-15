import { useEffect, useRef, useState, type ReactNode } from 'react'
import { PlanLockedNote } from './PlanLockedNote.tsx'

interface Props {
  value: number
  onChange: (v: number) => void
  options: number[]
  formatLabel: (v: number) => string
  // Omit for a never-locked dropdown. When provided, locked options render
  // disabled with a lock icon, and lockedNote shows once below the list.
  isLocked?: (v: number) => boolean
  lockedNote?: ReactNode
  // 'onColor' blends the closed button into a coloured or patterned background.
  tone?: 'default' | 'onColor'
}

const BUTTON_TONE = {
  default: 'border-gray-200 bg-white text-gray-900 focus:ring-indigo-500',
  onColor: 'border-white/40 bg-black/25 backdrop-blur-sm text-white hover:bg-black/35 focus:ring-white/70',
}
const CHEVRON_TONE = { default: 'text-gray-400', onColor: 'text-white/80' }

// Custom dropdown (not a native <select>) for a discrete numeric picker,
// with optional per-option locking for plan-gated choices.
export function OptionDropdown({ value, onChange, options, formatLabel, isLocked, lockedNote, tone = 'default' }: Props) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const anyLocked = isLocked != null && options.some((v) => isLocked(v))

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-1.5 px-2 py-1 border rounded-lg text-sm focus:outline-none focus:ring-2 ${BUTTON_TONE[tone]}`}
      >
        {formatLabel(value)}
        <span className={`${CHEVRON_TONE[tone]} text-xs`}>{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="absolute z-20 mt-1 min-w-[9rem] bg-white border border-gray-200 rounded-lg shadow-lg overflow-hidden">
          <div className="py-1 max-h-64 overflow-y-auto">
            {options.map((v) => {
              const locked = isLocked?.(v) ?? false
              return (
                <button
                  key={v}
                  type="button"
                  disabled={locked}
                  title={locked ? 'Requires a plan upgrade' : undefined}
                  onClick={() => { if (locked) return; onChange(v); setOpen(false) }}
                  className={`w-full flex items-center justify-between gap-3 text-left px-3 py-1.5 text-sm ${
                    locked
                      ? 'text-gray-300 cursor-not-allowed'
                      : v === value
                        ? 'bg-indigo-50 text-indigo-700 font-medium'
                        : 'text-gray-700 hover:bg-indigo-50'
                  }`}
                >
                  <span>{formatLabel(v)}</span>
                  {locked && <span aria-hidden className="text-amber-500">🔒</span>}
                </button>
              )
            })}
          </div>
          {anyLocked && (
            <div className="px-2 pt-0.5 pb-1.5 border-t border-gray-100">
              <PlanLockedNote>{lockedNote ?? 'Some options require a plan upgrade.'}</PlanLockedNote>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
