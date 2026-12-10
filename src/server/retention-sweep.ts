import * as Sentry from '@sentry/node'
import { pruneDomainRdapCache, pruneExpiredSessions, pruneIpqsCache, pruneSfsCache } from './db/index.js'
import { pruneTimelineScanDailyStats, pruneTimelineScanPosts } from './db/timeline-scan.js'

const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000

export type RetentionTask = () => Promise<void>

// Matches and daily totals past their retention.
async function pruneTimelineScan(): Promise<void> {
  pruneTimelineScanPosts()
  pruneTimelineScanDailyStats()
}

// Deletes expired rows once a day. The caches otherwise prune only when
// written to, and expired sessions never, so an idle install would keep
// expired rows indefinitely. One task failing doesn't stop the rest.
export async function runRetentionSweep(extraTasks: RetentionTask[] = []): Promise<void> {
  for (const task of [pruneIpqsCache, pruneSfsCache, pruneDomainRdapCache, pruneExpiredSessions, pruneTimelineScan, ...extraTasks]) {
    try {
      await task()
    } catch (err) {
      console.error('[retention-sweep] Task failed:', err)
      Sentry.captureException(err)
    }
  }
}

// Self-perpetuating, unref'd tick.
export function startRetentionSweep(extraTasks: RetentionTask[] = []): void {
  void runRetentionSweep(extraTasks)
    .finally(() => { setTimeout(() => startRetentionSweep(extraTasks), SWEEP_INTERVAL_MS).unref() })
}
