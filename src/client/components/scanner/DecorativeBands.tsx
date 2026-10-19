import { useState } from 'react'
import { MAX_DECORATIVE_BANDS, type DecorativeBand } from '../../../shared/scanner-defaults.ts'
import { ScoreInput, RemoveRowButton } from './ScoringPrimitives.tsx'
import { DecorativeDetails } from './DecorativeTester.tsx'
import { TierListRow, TierNumberInput, DuplicateTier, clampTierScore } from './TierList.tsx'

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
  return (
    <DuplicateTier
      duplicate={duplicate}
      note="another tier uses this %: only one will ever apply"
      title="Two tiers can't share the same percentage: give each tier a distinct threshold."
    >
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-gray-500">At</span>
        <TierNumberInput
          value={band.threshold} min={1} max={100} decimals width="w-16" ariaLabel="Decorative percent threshold"
          onChange={(threshold) => onChange({ threshold })}
        />
        <span className="text-xs text-gray-500">%+ decorative, score</span>
        <ScoreInput value={band.score} onChange={(v) => onChange({ score: clampTierScore(v) })} />
        <RemoveRowButton onClick={onRemove} />
      </div>
    </DuplicateTier>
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
    <TierListRow
      label={label} desc={desc} filterText={filterText} enabled={enabled} onToggle={onToggle}
      hint="Scores by how much of the text is a decorative font; the highest matching tier wins."
      tierCount={bands.length} maxTiers={MAX_DECORATIVE_BANDS} onAdd={addBand}
      footer={<DecorativeDetails bands={bands} />}
    >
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
    </TierListRow>
  )
}
