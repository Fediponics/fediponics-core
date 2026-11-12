import type { DryRunEntry } from './scanner-types.js'

// Dry runs save nothing, but an action taken from their results should log
// what the moderator saw. Held in memory only, briefly, and read by the
// account action routes when the client says the action came from a dry run.

const TTL_MS = 60 * 60 * 1000
// Per instance, so one busy instance can't push out another's. ~6 full dry runs.
const MAX_PER_INSTANCE = 500

// Only what the action log records; not the email, IPs or profile.
export type DryRunScore = Pick<DryRunEntry,
  'score' | 'raw_score' | 'reasons' | 'ip_country_code' | 'dns' | 'ip_reputation' | 'email_reputation'>

// Instance id → account id → score, oldest first.
const byInstance = new Map<string, Map<string, { score: DryRunScore; at: number }>>()

function pruneExpired(now: number): void {
  for (const [instanceId, scores] of byInstance) {
    for (const [accountId, { at }] of scores) {
      if (now - at <= TTL_MS) break
      scores.delete(accountId)
    }
    if (scores.size === 0) byInstance.delete(instanceId)
  }
}

export function rememberDryRun(instanceId: string, entries: DryRunEntry[]): void {
  const now = Date.now()
  pruneExpired(now)
  if (entries.length === 0) return
  let scores = byInstance.get(instanceId)
  if (!scores) byInstance.set(instanceId, scores = new Map())
  for (const e of entries) {
    // Re-insert so the Map's order stays oldest-first.
    scores.delete(e.account_id)
    scores.set(e.account_id, {
      score: {
        score: e.score,
        raw_score: e.raw_score,
        reasons: e.reasons,
        ip_country_code: e.ip_country_code,
        dns: e.dns,
        ip_reputation: e.ip_reputation,
        email_reputation: e.email_reputation,
      },
      at: now,
    })
  }
  for (const accountId of scores.keys()) {
    if (scores.size <= MAX_PER_INSTANCE) break
    scores.delete(accountId)
  }
}

export function getDryRunScore(instanceId: string, accountId: string): DryRunScore | null {
  const hit = byInstance.get(instanceId)?.get(accountId)
  if (!hit || Date.now() - hit.at > TTL_MS) return null
  return hit.score
}

export function forgetDryRunScores(instanceId?: string): void {
  if (instanceId === undefined) byInstance.clear()
  else byInstance.delete(instanceId)
}
