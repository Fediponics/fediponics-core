import { MAX_DOMAIN_AGE_BANDS, MAX_DOMAIN_AGE_DAYS, type DomainAgeBand } from '../../../shared/scanner-defaults.ts'
import { ScoreInput, RemoveRowButton } from './ScoringPrimitives.tsx'
import { TierListRow, TierNumberInput, clampTierScore } from './TierList.tsx'

function BandRow({ band, onChange, onRemove }: {
  band: DomainAgeBand
  onChange: (patch: Partial<DomainAgeBand>) => void
  onRemove: () => void
}) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="text-xs text-gray-500">Younger than</span>
      <TierNumberInput
        value={band.days} min={1} max={MAX_DOMAIN_AGE_DAYS} ariaLabel="Domain age in days"
        onChange={(days) => onChange({ days })}
      />
      <span className="text-xs text-gray-500">days, score</span>
      <ScoreInput value={band.score} onChange={(v) => onChange({ score: clampTierScore(v) })} />
      <RemoveRowButton onClick={onRemove} />
    </div>
  )
}

// Rows render in insertion order (not sorted by days) so editing a value never
// reorders rows under the admin's cursor; the scorer sorts them itself.
export function DomainAgeRow({
  label, desc, filterText,
  enabled, onToggle,
  bands, onChange,
}: {
  label: string; desc: string; filterText: string
  enabled: boolean; onToggle: () => void
  bands: DomainAgeBand[]; onChange: (bands: DomainAgeBand[]) => void
}) {
  const updateBand = (i: number, patch: Partial<DomainAgeBand>) => {
    const next = [...bands]
    next[i] = { ...next[i], ...patch }
    onChange(next)
  }

  return (
    <TierListRow
      label={label} desc={desc} filterText={filterText} enabled={enabled} onToggle={onToggle}
      hint={<>
        The youngest tier the domain falls under wins. Domains with no known registration date
        (common providers, or registries that don&apos;t publish one) are never scored.
      </>}
      tierCount={bands.length} maxTiers={MAX_DOMAIN_AGE_BANDS}
      onAdd={() => onChange([...bands, { days: 90, score: 10 }])}
    >
      {bands.map((band, i) => (
        <BandRow
          key={i}
          band={band}
          onChange={(patch) => updateBand(i, patch)}
          onRemove={() => onChange(bands.filter((_, j) => j !== i))}
        />
      ))}
    </TierListRow>
  )
}
