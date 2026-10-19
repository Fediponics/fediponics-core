import { MAX_IP_COUNT_BANDS, MAX_IP_COUNT, IP_WINDOW_PRESET_HOURS, formatWindowHours, type IpCountBand } from '../../../shared/scanner-defaults.ts'
import { ScoreInput, RemoveRowButton } from './ScoringPrimitives.tsx'
import { TierListRow, TierNumberInput, DuplicateTier, clampTierScore } from './TierList.tsx'

const tierKey = (b: IpCountBand) => `${b.count}/${b.withinHours ?? ''}`

function BandRow({ band, unit, onChange, onRemove, duplicate }: {
  band: IpCountBand
  unit: string
  onChange: (patch: Partial<IpCountBand>) => void
  onRemove: () => void
  duplicate: boolean
}) {
  // Keep a saved non-preset window selectable.
  const windowOptions = band.withinHours && !IP_WINDOW_PRESET_HOURS.includes(band.withinHours)
    ? [...IP_WINDOW_PRESET_HOURS, band.withinHours].sort((a, b) => a - b)
    : IP_WINDOW_PRESET_HOURS

  return (
    <DuplicateTier duplicate={duplicate} note="another tier has the same count and window: only one will ever apply">
      <div className="flex items-center gap-2 flex-wrap">
        <TierNumberInput
          value={band.count} min={2} max={MAX_IP_COUNT} ariaLabel={`Number of ${unit}`}
          onChange={(count) => onChange({ count })}
        />
        <span className="text-xs text-gray-500">or more {unit}</span>
        <select
          aria-label="Time window"
          value={band.withinHours ?? ''}
          onChange={(e) => onChange({ withinHours: e.target.value ? Number(e.target.value) : undefined })}
          className="px-2 py-1 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        >
          <option value="">at any time</option>
          {windowOptions.map((h) => <option key={h} value={h}>within {formatWindowHours(h)}</option>)}
        </select>
        <span className="text-xs text-gray-500">, score</span>
        <ScoreInput value={band.score} onChange={(v) => onChange({ score: clampTierScore(v) })} />
        <RemoveRowButton onClick={onRemove} />
      </div>
    </DuplicateTier>
  )
}

// Rows render in insertion order (not sorted) so editing a value never
// reorders rows under the admin's cursor; the scorer sorts them itself.
export function IpCountRow({
  label, desc, filterText, unit = 'IPs',
  enabled, onToggle,
  bands, onChange,
}: {
  label: string; desc: string; filterText: string
  unit?: string
  enabled: boolean; onToggle: () => void
  bands: IpCountBand[]; onChange: (bands: IpCountBand[]) => void
}) {
  const updateBand = (i: number, patch: Partial<IpCountBand>) => {
    const next = [...bands]
    next[i] = { ...next[i], ...patch }
    onChange(next)
  }
  const addBand = () => {
    // An any-time tier above the current highest count, or the first free count.
    const used = new Set(bands.map(tierKey))
    const top = Math.max(2, ...bands.map((b) => b.count + 1))
    const candidates = [top, ...Array.from({ length: MAX_IP_COUNT - 1 }, (_, i) => i + 2)]
    const count = candidates.find((c) => c <= MAX_IP_COUNT && !used.has(tierKey({ count: c, score: 0 }))) ?? MAX_IP_COUNT
    onChange([...bands, { count, score: 10 }])
  }

  const keyCounts = new Map<string, number>()
  for (const b of bands) keyCounts.set(tierKey(b), (keyCounts.get(tierKey(b)) ?? 0) + 1)

  return (
    <TierListRow
      label={label} desc={desc} filterText={filterText} enabled={enabled} onToggle={onToggle}
      hint={<>The highest-scoring tier the account reaches wins; tiers do not stack. A time window counts the most IPs used within any span of that length.</>}
      tierCount={bands.length} maxTiers={MAX_IP_COUNT_BANDS} onAdd={addBand}
    >
      {bands.map((band, i) => (
        <BandRow
          key={i}
          band={band}
          unit={unit}
          onChange={(patch) => updateBand(i, patch)}
          onRemove={() => onChange(bands.filter((_, j) => j !== i))}
          duplicate={(keyCounts.get(tierKey(band)) ?? 0) > 1}
        />
      ))}
    </TierListRow>
  )
}
