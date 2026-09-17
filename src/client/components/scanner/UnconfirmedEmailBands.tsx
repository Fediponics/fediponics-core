import { useState } from 'react'
import { MAX_UNCONFIRMED_EMAIL_BANDS, type UnconfirmedEmailBand } from '../../../shared/scanner-defaults.ts'
import { Toggle, ScoreInput, Highlight, RemoveRowButton } from './ScoringPrimitives.tsx'
import { useCommittedNumberInput } from '../../lib/useCommittedNumberInput.ts'

// Module-level (not a ref) so ids can be minted during render without
// tripping React's "don't read refs while rendering" rule. It's fine for
// values to be skipped under double-invocation (e.g. Strict Mode): the only
// requirement is monotonic uniqueness, not density.
let nextRowId = 0

// Bands are stored as whole hours; each row picks its own value + unit (like
// the onboarding post delay picker) so an admin can mix sub-day tiers ("6
// hours") with longer ones ("3 days") in the same list.
type PeriodUnit = 'hours' | 'days'
const PERIOD_UNIT_HOURS: Record<PeriodUnit, number> = { hours: 1, days: 24 }
function splitPeriodHours(totalHours: number): { value: number; unit: PeriodUnit } {
  if (totalHours !== 0 && totalHours % 24 === 0) return { value: totalHours / 24, unit: 'days' }
  return { value: totalHours, unit: 'hours' }
}

// Unit is sticky UI state, seeded once, NOT re-derived from band.hours on
// every render — deriving it live would snap 23→24 hours to "days" out
// from under the user typing.
function BandRow({ band, onChange, onRemove, maxAccountAgeHours }: {
  band: UnconfirmedEmailBand
  onChange: (patch: Partial<UnconfirmedEmailBand>) => void
  onRemove: () => void
  maxAccountAgeHours: number
}) {
  const [unit, setUnit] = useState<PeriodUnit>(() => splitPeriodHours(band.hours).unit)
  const value = band.hours / PERIOD_UNIT_HOURS[unit]
  // The scanner only looks at accounts younger than max_account_age_days,
  // so a tier past that age is dead configuration.
  const unreachable = band.hours > maxAccountAgeHours
  const { text, handleChange, handleFocus, handleBlur } = useCommittedNumberInput(
    value,
    (v) => onChange({ hours: Math.max(1, v) * PERIOD_UNIT_HOURS[unit] }),
  )

  return (
    <div className={unreachable ? 'rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5' : undefined}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-gray-500">After</span>
        <input
          type="number"
          aria-label="Period value"
          min={1}
          value={text}
          onChange={handleChange}
          onFocus={handleFocus}
          onBlur={handleBlur}
          className="w-16 px-2 py-1 border border-gray-200 rounded-lg text-sm text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <select
          aria-label="Period unit"
          value={unit}
          onChange={(e) => {
            const nextUnit = e.target.value as PeriodUnit
            setUnit(nextUnit)
            const roundedValue = Math.max(1, Math.round(band.hours / PERIOD_UNIT_HOURS[nextUnit]))
            onChange({ hours: roundedValue * PERIOD_UNIT_HOURS[nextUnit] })
          }}
          className="px-2 py-1 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        >
          <option value="hours">hours</option>
          <option value="days">days</option>
        </select>
        <span className="text-xs text-gray-500">score</span>
        <ScoreInput value={band.score} onChange={(v) => onChange({ score: v })} />
        <RemoveRowButton onClick={onRemove} />
      </div>
      {unreachable && (
        <p className="text-xs text-amber-700 mt-1" title="The interval tracker stops scanning accounts once they pass the max account age, so this tier's account will already be out of the scan window.">
          ⚠ this tier will never fire: its period is past the max account age above
        </p>
      )}
    </div>
  )
}

export function UnconfirmedEmailRow({
  label, desc, filterText,
  enabled, onToggle,
  bands, onChange,
  maxAccountAgeDays,
}: {
  label: string; desc: string; filterText: string
  enabled: boolean; onToggle: () => void
  bands: UnconfirmedEmailBand[]; onChange: (bands: UnconfirmedEmailBand[]) => void
  maxAccountAgeDays: number
}) {
  // Bands have no id field, and the list displays sorted by hours while
  // `bands` stays in insertion order, so array index isn't a stable React
  // key. Without one, removing a row can make React reuse a surviving
  // BandRow's mounted instance (and its sticky `unit` state) for a
  // *different* band. `rowIds` mirrors `bands` 1:1 and is touched only by
  // the add/remove handlers, so it falls out of sync — correctly — when
  // `bands` is replaced wholesale (e.g. loading a saved config).
  const [rowIds, setRowIds] = useState<number[]>(() => bands.map(() => nextRowId++))
  const effectiveRowIds = rowIds.length === bands.length ? rowIds : bands.map(() => nextRowId++)
  if (effectiveRowIds !== rowIds) setRowIds(effectiveRowIds)

  const updateBand = (i: number, patch: Partial<UnconfirmedEmailBand>) => {
    const next = [...bands]
    next[i] = { ...next[i], ...patch }
    onChange(next)
  }
  const addBand = () => {
    setRowIds([...effectiveRowIds, nextRowId++])
    onChange([...bands, { hours: 24, score: 10 }])
  }
  const removeBand = (i: number) => {
    setRowIds(effectiveRowIds.filter((_, j) => j !== i))
    onChange(bands.filter((_, j) => j !== i))
  }
  const maxAccountAgeHours = maxAccountAgeDays * 24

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
                The interval tracker only scans accounts up to {maxAccountAgeDays} {maxAccountAgeDays === 1 ? 'day' : 'days'} old; tiers past that will never be checked.
              </p>
              {bands
                .map((band, i) => ({ band, i, rowId: effectiveRowIds[i] }))
                .sort((a, b) => a.band.hours - b.band.hours)
                .map(({ band, i, rowId }) => (
                  <BandRow
                    key={rowId}
                    band={band}
                    onChange={(patch) => updateBand(i, patch)}
                    onRemove={() => removeBand(i)}
                    maxAccountAgeHours={maxAccountAgeHours}
                  />
                ))}
              {bands.length < MAX_UNCONFIRMED_EMAIL_BANDS ? (
                <button
                  type="button"
                  onClick={addBand}
                  className="text-xs text-indigo-500 hover:text-indigo-700"
                >+ Add tier</button>
              ) : (
                <span className="text-xs text-gray-400">Max {MAX_UNCONFIRMED_EMAIL_BANDS} tiers</span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
