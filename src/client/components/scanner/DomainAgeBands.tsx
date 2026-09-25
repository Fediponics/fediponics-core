import { MAX_DOMAIN_AGE_BANDS, MAX_DOMAIN_AGE_DAYS, type DomainAgeBand } from '../../../shared/scanner-defaults.ts'
import { Toggle, ScoreInput, Highlight, RemoveRowButton } from './ScoringPrimitives.tsx'
import { useCommittedNumberInput } from '../../lib/useCommittedNumberInput.ts'

function BandRow({ band, onChange, onRemove }: {
  band: DomainAgeBand
  onChange: (patch: Partial<DomainAgeBand>) => void
  onRemove: () => void
}) {
  const { text, handleChange, handleFocus, handleBlur } = useCommittedNumberInput(
    band.days,
    (v) => onChange({ days: Math.min(MAX_DOMAIN_AGE_DAYS, Math.max(1, Math.round(v))) }),
  )

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="text-xs text-gray-500">Younger than</span>
      <input
        type="number"
        aria-label="Domain age in days"
        min={1}
        max={MAX_DOMAIN_AGE_DAYS}
        value={text}
        onChange={handleChange}
        onFocus={handleFocus}
        onBlur={handleBlur}
        className="w-20 px-2 py-1 border border-gray-200 rounded-lg text-sm text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
      />
      <span className="text-xs text-gray-500">days, score</span>
      <ScoreInput value={band.score} onChange={(v) => onChange({ score: v })} />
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
    <div className="px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <Toggle on={enabled} onToggle={onToggle} />
        <div className="flex-1 min-w-0">
          <span className={`text-sm font-medium ${enabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={label} filter={filterText} /></span>
          <span className="text-xs text-gray-400 ml-2"><Highlight text={desc} filter={filterText} /></span>
          {enabled && (
            <div className="mt-2 space-y-1.5">
              <p className="text-xs text-gray-400">
                The youngest tier the domain falls under wins. Domains with no known registration date
                (common providers, or registries that don&apos;t publish one) are never scored.
              </p>
              {bands.map((band, i) => (
                <BandRow
                  key={i}
                  band={band}
                  onChange={(patch) => updateBand(i, patch)}
                  onRemove={() => onChange(bands.filter((_, j) => j !== i))}
                />
              ))}
              {bands.length < MAX_DOMAIN_AGE_BANDS ? (
                <button
                  type="button"
                  onClick={() => onChange([...bands, { days: 90, score: 10 }])}
                  className="text-xs text-indigo-500 hover:text-indigo-700"
                >+ Add tier</button>
              ) : (
                <span className="text-xs text-gray-400">Max {MAX_DOMAIN_AGE_BANDS} tiers</span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
