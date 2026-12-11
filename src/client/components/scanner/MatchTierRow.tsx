import {
  MAX_MATCH_TIERS, MATCH_TIER_COUNT_MAX, effectiveMatchTiers, type MatchTier, type MatchTierSignalKey, type TieredSignalCheck,
} from '../../../shared/scanner-signal-configs.ts'
import { ScoreInput, RemoveRowButton } from './ScoringPrimitives.tsx'
import { TierListRow, TierNumberInput, DuplicateTier, clampTierScore, patchTier } from './TierList.tsx'

// Toggle + "N or more other accounts → score" tiers for a batch-match signal.
// `score` is left alone, so a reset derives the default tiers from it again.
export function MatchTierRow<C extends TieredSignalCheck>({ signalKey, label, desc, filterText, check, onChange }: {
  signalKey: MatchTierSignalKey
  label: string; desc: string; filterText: string
  check: C; onChange: (check: C) => void
}) {
  const tiers = effectiveMatchTiers(check, signalKey)
  const setTiers = (matchTiers: MatchTier[]) => onChange({ ...check, matchTiers })
  const counts = tiers.map((t) => t.count)
  const topCount = Math.max(0, ...counts)
  // One more account than the highest tier, scoring 10 above it.
  const addTier = () => setTiers([...tiers, {
    count: topCount + 1,
    score: clampTierScore(Math.max(0, ...tiers.map((t) => t.score)) + 10),
  }])

  return (
    <TierListRow
      label={label} desc={desc} filterText={filterText}
      enabled={check.enabled} onToggle={() => onChange({ ...check, enabled: !check.enabled })}
      hint={<>The highest-scoring tier the account reaches wins; tiers do not stack.</>}
      tierCount={tiers.length} maxTiers={MAX_MATCH_TIERS} onAdd={addTier}
      addBlocked={topCount >= MATCH_TIER_COUNT_MAX ? `A tier already covers the most accounts (${MATCH_TIER_COUNT_MAX})` : undefined}
      footer={check.matchTiers && (
        <button type="button" onClick={() => onChange({ ...check, matchTiers: null })} className="text-xs text-gray-500 hover:text-gray-700">
          Reset to default tiers
        </button>
      )}
    >
      {tiers.map((tier, i) => (
        <DuplicateTier key={i} duplicate={counts.indexOf(tier.count) !== i || counts.lastIndexOf(tier.count) !== i} note="another tier has the same count: only the higher score applies">
          <div className="flex items-center gap-2 flex-wrap">
            <TierNumberInput
              value={tier.count} min={1} max={MATCH_TIER_COUNT_MAX} ariaLabel="Number of other matching accounts"
              onChange={(count) => setTiers(patchTier(tiers, i, { count }))}
            />
            <span className="text-xs text-gray-500">or more other accounts, score</span>
            <ScoreInput value={tier.score} onChange={(v) => setTiers(patchTier(tiers, i, { score: clampTierScore(v) }))} />
            {tiers.length > 1 && <RemoveRowButton onClick={() => setTiers(tiers.filter((_, j) => j !== i))} />}
          </div>
        </DuplicateTier>
      ))}
    </TierListRow>
  )
}
