import * as Sentry from '@sentry/node'
import { IFTAS_CATALOG } from './iftas-catalog.js'
import { getIftasListStats } from './db/iftas.js'
import { refreshIftasList } from './iftas-fetch.js'
import { applyNewIftasEntries, syncAndRetractIftasList, retryPendingIftasRetractions } from './iftas-sync.js'

// How often each list is actually re-fetched from IFTAS. The tick itself
// runs far more often (see TICK_INTERVAL_MS) but is a cheap no-op for any
// list that isn't due yet: this is what keeps polling infrequent without
// needing a second timer.
const REFRESH_INTERVAL_MS = Number(process.env.IFTAS_REFRESH_INTERVAL_MS) || 24 * 60 * 60 * 1000
const TICK_INTERVAL_MS = 30 * 60 * 1000

// Guards against a manual "Check now" and the scheduled tick deciding the
// same list is due at the same moment: the cooldown check in iftas-routes.ts
// only reads lastFetchedAt, which isn't written until refreshIftasList
// completes, so two triggers landing close together would otherwise both
// fetch the full CSV and the full live domain state per subscribed instance
// concurrently, and race to auto-apply the same pending action twice.
const listsCurrentlyRefreshing = new Set<string>()

export async function refreshAndSyncIftasList(listId: string): Promise<void> {
  if (listsCurrentlyRefreshing.has(listId)) return
  listsCurrentlyRefreshing.add(listId)
  try {
    const { removed } = await refreshIftasList(listId)
    // Reconciles new entries and processes this refresh's retraction diff
    // together, per subscribed instance, sharing one live-state fetch each
    // (see syncAndRetractIftasList) instead of fetching it twice.
    await syncAndRetractIftasList(listId, removed)
  } finally {
    listsCurrentlyRefreshing.delete(listId)
  }
}

// Deliberately separate from refreshAndSyncIftasList's IFTAS fetch: Mastodon's
// own per-token rate limit is a 5-minute fixed window (rack_attack's
// throttle_per_token_api), so a backlog stranded by a rate-limit pause is
// retryable within minutes: gating its retry on the once-a-day content
// refresh (REFRESH_INTERVAL_MS) would make it wait up to a full day for no
// reason. applyNewIftasEntries is cheap to call when there's nothing
// outstanding (pure DB lookups, no network) so running it every tick for
// every list is fine.
export async function runIftasTick(): Promise<void> {
  const now = Date.now()
  for (const list of IFTAS_CATALOG) {
    try {
      const { lastFetchedAt } = getIftasListStats(list.id)
      const dueAt = lastFetchedAt ? lastFetchedAt * 1000 + REFRESH_INTERVAL_MS : 0
      if (now >= dueAt) {
        await refreshAndSyncIftasList(list.id)
      } else {
        await applyNewIftasEntries(list.id)
      }
      // Independent of the due-refresh branch above: a retraction stranded
      // by a transient live-state fetch failure is retryable within
      // minutes (see retryPendingIftasRetractions), not tied to the list's
      // 24h refresh interval.
      await retryPendingIftasRetractions(list.id)
    } catch (err) {
      console.error(`[iftas] Tick failed for list ${list.id}:`, err)
      Sentry.captureException(err)
    }
  }
}

// Self-perpetuating, unref'd tick: same pattern as startOnboardingTick.
//
// Wrapped in a Sentry Cron Monitor: runIftasTick() catches and reports each
// list's own errors internally, so it practically never rejects — this
// check-in isn't watching for a failed sync, it's watching for the tick
// itself going silent (hung process, uncaught exception escaping the loop),
// which would otherwise stop IFTAS list enforcement for every subscribed
// instance with no signal anywhere.
export function startIftasTick(): void {
  Sentry.withMonitor(
    'iftas-tick',
    () => runIftasTick(),
    {
      schedule: { type: 'interval', value: TICK_INTERVAL_MS / 60_000, unit: 'minute' },
      checkinMargin: 5,
      maxRuntime: 15,
    }
  )
    .catch((err) => console.error('[iftas] Tick failed:', err))
    .finally(() => { setTimeout(startIftasTick, TICK_INTERVAL_MS).unref() })
}
