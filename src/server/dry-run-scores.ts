import { randomUUID } from 'node:crypto'
import type { DryRunEntry } from './scanner-types.js'

// Dry runs save nothing, but an action taken from their results should log
// what the moderator saw. Each run's scores are held in memory only, briefly,
// under a ref returned with the run; the account action routes read the
// scores for the ref the client sends, so they always come from that run.

const TTL_MS = 60 * 60 * 1000
// Per instance, so one busy instance can't push out another's. ~6 full dry runs.
const MAX_PER_INSTANCE = 500

// Only what the action log records; not the email, IPs or profile.
export type DryRunScore = Pick<DryRunEntry,
  'score' | 'raw_score' | 'reasons' | 'ip_country_code' | 'dns' | 'ip_reputation' | 'email_reputation'>

// Instance id → "ref account id" → score, oldest first.
const byInstance = new Map<string, Map<string, { score: DryRunScore; at: number }>>()

const keyFor = (ref: string, accountId: string) => `${ref} ${accountId}`

function pruneExpired(now: number): void {
  for (const [instanceId, scores] of byInstance) {
    for (const [key, { at }] of scores) {
      if (now - at <= TTL_MS) break
      scores.delete(key)
    }
    if (scores.size === 0) byInstance.delete(instanceId)
  }
}

// Returns the ref the client sends back with an action taken from this run.
export function rememberDryRun(instanceId: string, entries: DryRunEntry[]): string {
  const ref = randomUUID()
  const now = Date.now()
  pruneExpired(now)
  if (entries.length === 0) return ref
  let scores = byInstance.get(instanceId)
  if (!scores) byInstance.set(instanceId, scores = new Map())
  for (const e of entries) {
    scores.set(keyFor(ref, e.account_id), {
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
  for (const key of scores.keys()) {
    if (scores.size <= MAX_PER_INSTANCE) break
    scores.delete(key)
  }
  return ref
}

export function getDryRunScore(instanceId: string, ref: string, accountId: string): DryRunScore | null {
  const hit = byInstance.get(instanceId)?.get(keyFor(ref, accountId))
  if (!hit || Date.now() - hit.at > TTL_MS) return null
  return hit.score
}

export function forgetDryRunScores(instanceId?: string): void {
  if (instanceId === undefined) byInstance.clear()
  else byInstance.delete(instanceId)
}
