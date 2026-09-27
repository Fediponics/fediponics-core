import * as Sentry from '@sentry/node'
import { getTokensDueForStaffReverify, markTokenStaffVerified, recordStaffCheckFailure, endSessionsForToken, type TokenDueForStaffReverify } from './db/index.js'
import { instanceFetch } from './ssrf.js'
import { parseRolePermissions, hasStaffPermissions, hasAdministratorPermission } from './mastodon-roles.js'

// Re-checks the staff role behind each live session daily, signing out anyone
// Mastodon no longer reports as staff (demoted, suspended, token revoked).
const REVERIFY_INTERVAL_MS = Number(process.env.STAFF_REVERIFY_INTERVAL_MS) || 24 * 60 * 60 * 1000
const TICK_INTERVAL_MS = 30 * 60 * 1000
// Max checks per tick; the rest wait for the next one.
const BATCH_SIZE = 50
const VERIFY_TIMEOUT_MS = 10_000

// Failed checks back off 1h, 2h, 4h … up to a day, so dead instances don't hog the batch.
const BACKOFF_BASE_SECONDS = 60 * 60
const BACKOFF_MAX_SECONDS = 24 * 60 * 60
export function staffCheckBackoffSeconds(failures: number): number {
  return Math.min(BACKOFF_BASE_SECONDS * 2 ** (failures - 1), BACKOFF_MAX_SECONDS)
}
// 5 failures ≈ 31h unconfirmed.
const PROLONGED_FAILURE_COUNT = 5

// 401 revoked token, 403 disabled/unapproved login, 422 no user (Api::BaseController#require_user!).
const DEFINITIVE_REJECTIONS = new Set([401, 403, 422])

export type StaffReverifyOutcome = 'verified' | 'signed_out' | 'retry'

export async function reverifyToken(token: TokenDueForStaffReverify): Promise<StaffReverifyOutcome> {
  const who = `@${token.username ?? '?'} on ${token.instance_url}`
  let res: Awaited<ReturnType<typeof instanceFetch>>
  try {
    res = await instanceFetch(`${token.instance_url}/api/v1/accounts/verify_credentials`, {
      headers: { Authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    })
  } catch (err) {
    // Unreachable: not evidence either way.
    return retryLater(token, who, `unreachable (${err instanceof Error ? err.message : String(err)})`)
  }

  if (DEFINITIVE_REJECTIONS.has(res.status)) {
    if (await endSessionsForToken(token) > 0) console.log(`[staff-reverify] ${who}: Mastodon returned ${res.status}, signed out`)
    return 'signed_out'
  }
  // 429, 5xx and anything else unexpected are transient.
  if (!res.ok) return retryLater(token, who, `HTTP ${res.status}`)

  let account: { role?: { name?: string; permissions?: unknown } | null }
  try {
    account = await res.json() as typeof account
  } catch {
    return retryLater(token, who, 'unparseable response')
  }
  const perms = parseRolePermissions(account)
  if (!hasStaffPermissions(perms)) {
    if (await endSessionsForToken(token) > 0) console.log(`[staff-reverify] ${who}: no longer holds a staff role, signed out`)
    return 'signed_out'
  }
  await markTokenStaffVerified(token, account.role?.name ?? null, hasAdministratorPermission(perms))
  return 'verified'
}

async function retryLater(token: TokenDueForStaffReverify, who: string, reason: string): Promise<StaffReverifyOutcome> {
  const failures = await recordStaffCheckFailure(token, staffCheckBackoffSeconds)
  if (failures >= PROLONGED_FAILURE_COUNT) {
    const message = `[staff-reverify] ${who}: staff role unconfirmed after ${failures} consecutive failed checks (latest: ${reason}); session still active`
    console.warn(message)
    // Alert once per streak.
    if (failures === PROLONGED_FAILURE_COUNT) Sentry.captureMessage(message, 'warning')
  }
  return 'retry'
}

export async function runStaffReverifyTick(): Promise<void> {
  const verifiedBefore = Math.floor((Date.now() - REVERIFY_INTERVAL_MS) / 1000)
  for (const token of await getTokensDueForStaffReverify(verifiedBefore, BATCH_SIZE)) {
    try {
      await reverifyToken(token)
    } catch (err) {
      console.error(`[staff-reverify] Re-check failed for token ${token.id}:`, err)
      Sentry.captureException(err)
    }
  }
}

// Self-perpetuating, unref'd tick: same pattern as startIftasTick.
export function startStaffReverifyTick(): void {
  runStaffReverifyTick()
    .catch((err) => {
      console.error('[staff-reverify] Tick failed:', err)
      Sentry.captureException(err)
    })
    .finally(() => { setTimeout(startStaffReverifyTick, TICK_INTERVAL_MS).unref() })
}
