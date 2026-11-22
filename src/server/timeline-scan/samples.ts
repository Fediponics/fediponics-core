import { DRY_RUN_SAMPLE_MS, conditionsKey, type RuleCondition, type RuleStats, type ScanScope } from '../../shared/timeline-scan-rules.js'

// Dry runs on recent posts, kept for an hour so saving the same conditions,
// on the same scope, can start the rule's counts from one. In memory only:
// after a restart the dry run is run again.
const TTL_MS = DRY_RUN_SAMPLE_MS
const MAX_PER_INSTANCE = 20

const samples = new Map<string, Map<string, { stats: RuleStats; at: number }>>()
const keyOf = (scope: ScanScope, groups: RuleCondition[][]) => `${scope}\n${conditionsKey(groups)}`

export function recordSample(instanceId: string, scope: ScanScope, groups: RuleCondition[][], stats: RuleStats, now = Date.now()): void {
  const forInstance = samples.get(instanceId) ?? new Map<string, { stats: RuleStats; at: number }>()
  const key = keyOf(scope, groups)
  forInstance.delete(key)
  forInstance.set(key, { stats, at: now })
  // Oldest first, as Maps keep insertion order.
  for (const [k, v] of forInstance) if (forInstance.size > MAX_PER_INSTANCE || now - v.at > TTL_MS) forInstance.delete(k)
  samples.set(instanceId, forInstance)
}

export function sampleFor(instanceId: string, scope: ScanScope, groups: RuleCondition[][], now = Date.now()): RuleStats | null {
  const found = samples.get(instanceId)?.get(keyOf(scope, groups))
  return found && now - found.at <= TTL_MS ? found.stats : null
}

export function clearSamples(instanceId: string): void {
  samples.delete(instanceId)
}
