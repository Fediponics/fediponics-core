import type { ReactNode } from 'react'
import { Toggle, Highlight } from './ScoringPrimitives.tsx'
import { useCommittedNumberInput } from '../../lib/useCommittedNumberInput.ts'

// Tier scores are validated server-side as whole numbers 1–100; an
// out-of-range value would get the whole tier list dropped on save.
export const clampTierScore = (v: number) => Math.min(100, Math.max(1, Math.round(v)))

// A copy of `tiers` with tier `i` patched.
export const patchTier = <T,>(tiers: T[], i: number, patch: Partial<T>): T[] =>
  tiers.map((t, j) => (j === i ? { ...t, ...patch } : t))

// A number field that commits values clamped to [min, max] (rounded unless
// `decimals` is set), so a tier can never hold a value the server rejects.
export function TierNumberInput({ value, min, max, ariaLabel, onChange, decimals = false, width = 'w-20' }: {
  value: number; min: number; max: number; ariaLabel: string
  onChange: (v: number) => void
  decimals?: boolean; width?: string
}) {
  const { text, handleChange, handleFocus, handleBlur } = useCommittedNumberInput(
    value,
    (v) => onChange(Math.min(max, Math.max(min, decimals ? v : Math.round(v)))),
    { min, max },
  )
  return (
    <input
      type="number"
      aria-label={ariaLabel}
      min={min}
      max={max}
      value={text}
      onChange={handleChange}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className={`${width} px-2 py-1 border border-gray-200 rounded-lg text-sm text-center focus:outline-none focus:ring-2 focus:ring-indigo-500`}
    />
  )
}

// Amber wrapper + note for a tier that duplicates another, so only one applies.
export function DuplicateTier({ duplicate, note, title, children }: {
  duplicate: boolean; note: string; title?: string; children: ReactNode
}) {
  return (
    <div className={duplicate ? 'rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5' : undefined}>
      {children}
      {duplicate && <p className="text-xs text-amber-700 mt-1" title={title}>⚠ {note}</p>}
    </div>
  )
}

// Toggle + label + description, and when enabled: a hint, the tier rows,
// and "+ Add tier" (or the max-tiers note).
export function TierListRow({
  label, desc, filterText, enabled, onToggle,
  hint, tierCount, maxTiers, onAdd, addBlocked, children, footer,
}: {
  label: string; desc: string; filterText: string
  enabled: boolean; onToggle: () => void
  hint: ReactNode
  tierCount: number; maxTiers: number; onAdd: () => void
  addBlocked?: string  // shown instead of "+ Add tier" when no new tier fits
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <div className="px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <Toggle on={enabled} onToggle={onToggle} />
        <div className="flex-1 min-w-0">
          <span className={`text-sm font-medium ${enabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={label} filter={filterText} /></span>
          <span className="text-xs text-gray-400 ml-2"><Highlight text={desc} filter={filterText} /></span>
          {enabled && (
            <div className="mt-2 space-y-1.5">
              <p className="text-xs text-gray-400">{hint}</p>
              {children}
              {tierCount >= maxTiers ? (
                <span className="text-xs text-gray-400">Max {maxTiers} tiers</span>
              ) : addBlocked ? (
                <span className="text-xs text-gray-400">{addBlocked}</span>
              ) : (
                <button
                  type="button"
                  onClick={onAdd}
                  className="text-xs text-indigo-500 hover:text-indigo-700"
                >+ Add tier</button>
              )}
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
