import { useState } from 'react'
import { MAX_DECORATIVE_BANDS, type DecorativeBand } from '../../../shared/scanner-defaults.ts'
import { Toggle, ScoreInput, Highlight, RemoveRowButton } from './ScoringPrimitives.tsx'
import { DecorativeDetails } from './DecorativeTester.tsx'
import { useCommittedNumberInput } from '../../lib/useCommittedNumberInput.ts'

// Module-level id source (not a ref) so rows keep a stable React key across
// add/remove even though bands themselves carry no id — same rationale as
// UnconfirmedEmailBands.tsx.
let nextRowId = 0

function BandRow({ band, onChange, onRemove, duplicate }: {
  band: DecorativeBand
  onChange: (patch: Partial<DecorativeBand>) => void
  onRemove: () => void
  duplicate: boolean
}) {
  const { text, handleChange, handleFocus, handleBlur } = useCommittedNumberInput(
    band.threshold,
    (v) => onChange({ threshold: Math.min(100, Math.max(1, v)) }),
  )
  return (
    <div className={duplicate ? 'rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5' : undefined}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-gray-500">At</span>
        <input
          type="number"
          aria-label="Decorative percent threshold"
          min={1}
          max={100}
          value={text}
          onChange={handleChange}
          onFocus={handleFocus}
          onBlur={handleBlur}
          className="w-16 px-2 py-1 border border-gray-200 rounded-lg text-sm text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <span className="text-xs text-gray-500">%+ decorative, score</span>
        <ScoreInput value={band.score} onChange={(v) => onChange({ score: v })} />
        <RemoveRowButton onClick={onRemove} />
      </div>
      {duplicate && (
        <p className="text-xs text-amber-700 mt-1" title="Two tiers can't share the same percentage: give each tier a distinct threshold.">
          ⚠ another tier uses this %: only one will ever apply
        </p>
      )}
    </div>
  )
}

export function DecorativeScriptRow({
  label, desc, filterText,
  enabled, onToggle,
  bands, onChange,
}: {
  label: string; desc: string; filterText: string
  enabled: boolean; onToggle: () => void
  bands: DecorativeBand[]; onChange: (bands: DecorativeBand[]) => void
}) {
  // rowIds mirrors bands 1:1 by position; regenerated when bands is replaced
  // wholesale from outside (e.g. loading a saved config). See UnconfirmedEmailBands.
  const [rowIds, setRowIds] = useState<number[]>(() => bands.map(() => nextRowId++))
  const effectiveRowIds = rowIds.length === bands.length ? rowIds : bands.map(() => nextRowId++)
  if (effectiveRowIds !== rowIds) setRowIds(effectiveRowIds)

  const updateBand = (i: number, patch: Partial<DecorativeBand>) => {
    const next = [...bands]
    next[i] = { ...next[i], ...patch }
    onChange(next)
  }
  const addBand = () => {
    // Pick a starting % that no existing tier uses, so a fresh row never
    // collides. Prefer round tiers, then fall back to any free 5-step value.
    const used = new Set(bands.map((b) => b.threshold))
    const candidates = [50, 60, 70, 80, 90, 40, 30, 20, 10, ...Array.from({ length: 20 }, (_, i) => (i + 1) * 5)]
    const threshold = candidates.find((t) => !used.has(t)) ?? 50
    setRowIds([...effectiveRowIds, nextRowId++])
    onChange([...bands, { threshold, score: 8 }])
  }
  const removeBand = (i: number) => {
    setRowIds(effectiveRowIds.filter((_, j) => j !== i))
    onChange(bands.filter((_, j) => j !== i))
  }

  // A % used by more than one tier is ambiguous (only the first match scores), so
  // flag every row that shares its threshold with another.
  const thresholdCounts = new Map<number, number>()
  for (const b of bands) thresholdCounts.set(b.threshold, (thresholdCounts.get(b.threshold) ?? 0) + 1)

  return (
    <div className="px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <Toggle on={enabled} onToggle={onToggle} />
        <div className="flex-1 min-w-0">
          <span className={`text-sm font-medium ${enabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={label} filter={filterText} /></span>
          <span className="text-xs text-gray-400 ml-2"><Highlight text={desc} filter={filterText} /></span>
          {enabled && (
            <div className="mt-2 space-y-1.5">
              <p className="text-xs text-gray-400">Scores by how much of the text is a decorative font; the highest matching tier wins.</p>
              {bands
                .map((band, i) => ({ band, i, rowId: effectiveRowIds[i] }))
                .sort((a, b) => b.band.threshold - a.band.threshold)
                .map(({ band, i, rowId }) => (
                  <BandRow
                    key={rowId}
                    band={band}
                    onChange={(patch) => updateBand(i, patch)}
                    onRemove={() => removeBand(i)}
                    duplicate={(thresholdCounts.get(band.threshold) ?? 0) > 1}
                  />
                ))}
              {bands.length < MAX_DECORATIVE_BANDS ? (
                <button
                  type="button"
                  onClick={addBand}
                  className="text-xs text-indigo-500 hover:text-indigo-700"
                >+ Add tier</button>
              ) : (
                <span className="text-xs text-gray-400">Max {MAX_DECORATIVE_BANDS} tiers</span>
              )}
              <DecorativeDetails bands={bands} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
