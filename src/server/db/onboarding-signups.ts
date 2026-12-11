import db from './client.js'

export type SignupDiscoveryMethod = 'webhook' | 'reconciliation'
const SIGNUP_DISCOVERY_METHODS: readonly SignupDiscoveryMethod[] = ['webhook', 'reconciliation']

export interface SignupQueueEntry {
  id: number
  instance_id: string
  account_id: string
  account_username: string
  account_created_at: number
  discovered_via: SignupDiscoveryMethod
  discovered_at: number
  // First tick that observed email-confirmation (Mastodon gives only a
  // boolean, no timestamp). NULL until observed. Delays anchor to
  // max(discovered_at, confirmed_at).
  confirmed_at: number | null
  // Why the send tick last held off (condition, language, unconfirmed,
  // quiet hours, scope, …). NULL = nothing withheld. Surfaced in the queue UI.
  last_skip_reason: string | null
}

// First writer keeps discovered_via/discovered_at; a later duplicate
// discovery is a no-op, not an update. Returns whether it inserted.
//
// account_id/account_username/account_created_at are NOT NULL, and
// discovered_via has a CHECK (discovered_via IN ('webhook', 'reconciliation')).
// ON CONFLICT (instance_id, account_id) DO NOTHING only suppresses a
// conflict on that arbiter, not a NOT NULL/CHECK violation on these fields —
// unlike the old INSERT OR IGNORE this replaced, which swallowed any
// constraint violation. Validate here once so every caller (current and
// future) is protected by construction rather than by each remembering its
// own guard — today's two callers pass a compile-time-literal
// discoveredVia, but that guarantee is erased for anything constructing
// `fields` from external/deserialized data.
export function enqueueOnboardingSignup(instanceId: string, fields: {
  accountId: string; accountUsername: string; accountCreatedAt: number; discoveredVia: SignupDiscoveryMethod
}): boolean {
  if (
    !fields.accountId || !fields.accountUsername || !Number.isFinite(fields.accountCreatedAt) ||
    !SIGNUP_DISCOVERY_METHODS.includes(fields.discoveredVia)
  ) {
    console.warn(`[onboarding:${instanceId}] refusing to enqueue signup with missing/invalid fields:`, fields)
    return false
  }
  const result = db.prepare(
    `INSERT INTO onboarding_signup_queue
      (instance_id, account_id, account_username, account_created_at, discovered_via)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (instance_id, account_id) DO NOTHING`
  ).run(instanceId, fields.accountId, fields.accountUsername, fields.accountCreatedAt, fields.discoveredVia)
  return result.changes > 0
}

// Stamps the first-observed confirmation time. Only writes when still
// NULL, so a later tick can't move the anchor once set.
export function setSignupConfirmedAt(id: number, instanceId: string, confirmedAt: number): void {
  db.prepare(
    'UPDATE onboarding_signup_queue SET confirmed_at = ? WHERE id = ? AND instance_id = ? AND confirmed_at IS NULL'
  ).run(confirmedAt, id, instanceId)
}

// Same as setSignupConfirmedAt but keyed by account_id, for callers with
// a fresh account object but no queue row (the reconciliation bulk fetch).
export function setSignupConfirmedAtByAccount(instanceId: string, accountId: string, confirmedAt: number): void {
  db.prepare(
    'UPDATE onboarding_signup_queue SET confirmed_at = ? WHERE instance_id = ? AND account_id = ? AND confirmed_at IS NULL'
  ).run(confirmedAt, instanceId, accountId)
}

// Records (or clears) why the send tick last withheld an account, for the
// queue UI's "why hasn't X been onboarded?".
export function setSignupSkipReason(id: number, instanceId: string, reason: string | null): void {
  db.prepare(
    'UPDATE onboarding_signup_queue SET last_skip_reason = ? WHERE id = ? AND instance_id = ?'
  ).run(reason, id, instanceId)
}

// Unpaginated — the send tick needs every queued signup to find
// due-and-unclaimed posts. GET /api/onboarding/queue uses the paginated
// variant below.
export function getSignupQueueForInstance(instanceId: string): SignupQueueEntry[] {
  return db.prepare(
    'SELECT * FROM onboarding_signup_queue WHERE instance_id = ? ORDER BY account_created_at DESC'
  ).all(instanceId) as SignupQueueEntry[]
}

export function getSignupQueueEntryById(id: number, instanceId: string): SignupQueueEntry | null {
  return (db.prepare(
    'SELECT * FROM onboarding_signup_queue WHERE id = ? AND instance_id = ?'
  ).get(id, instanceId) as SignupQueueEntry | undefined) ?? null
}

export function getSignupQueueForInstancePaginated(
  instanceId: string, limit: number, offset: number
): { entries: SignupQueueEntry[]; total: number } {
  const { count } = db.prepare(
    'SELECT COUNT(*) as count FROM onboarding_signup_queue WHERE instance_id = ?'
  ).get(instanceId) as { count: number }
  const entries = db.prepare(
    'SELECT * FROM onboarding_signup_queue WHERE instance_id = ? ORDER BY account_created_at DESC LIMIT ? OFFSET ?'
  ).all(instanceId, limit, offset) as SignupQueueEntry[]
  return { entries, total: count }
}

// Bulk query for skipping already-claimed (post, account) pairs. Counts a
// row regardless of status_id (claimed, not confirmed-sent) — mirrors
// claimOnboardingSend's UNIQUE(post, account) dedup. A crash-stuck claim
// gets deleted by deleteStaleClaimedOnboardingSends, reopening the pair.
// Don't reuse where you need to know a post *actually went out* — see
// getConfirmedSendKeysForInstance.
export function getClaimedSendKeysForInstance(instanceId: string): Set<string> {
  const rows = db.prepare(
    'SELECT onboarding_post_id, account_id FROM onboarding_post_sends WHERE instance_id = ?'
  ).all(instanceId) as { onboarding_post_id: number; account_id: string }[]
  return new Set(rows.map((r) => `${r.onboarding_post_id}:${r.account_id}`))
}

// Unlike getClaimedSendKeysForInstance, only counts a row once status_id
// is set — Mastodon confirmed it, not just that a claim was made. A claim
// can sit NULL for up to STALE_CLAIM_SECONDS after a crash; treating that
// as "sent" would wrongly drop the signup or report "done" prematurely.
export function getConfirmedSendKeysForInstance(instanceId: string): Set<string> {
  const rows = db.prepare(
    'SELECT onboarding_post_id, account_id FROM onboarding_post_sends WHERE instance_id = ? AND status_id IS NOT NULL'
  ).all(instanceId) as { onboarding_post_id: number; account_id: string }[]
  return new Set(rows.map((r) => `${r.onboarding_post_id}:${r.account_id}`))
}

export function deleteOldSignupQueueEntries(cutoffUnixSeconds: number): void {
  db.prepare('DELETE FROM onboarding_signup_queue WHERE account_created_at < ?').run(cutoffUnixSeconds)
}

// Drops never-confirmed signups older than the cutoff. These accumulate
// from people who never confirm: perpetually "due," crowding out
// confirmed users from a tight budget. Recently-discovered ones are left
// alone since they may still confirm; reconciliation re-adds them later.
export function deleteStaleUnconfirmedSignups(cutoffUnixSeconds: number): void {
  db.prepare('DELETE FROM onboarding_signup_queue WHERE confirmed_at IS NULL AND discovered_at < ?').run(cutoffUnixSeconds)
}

// A queue row otherwise lingers until GC even after its account received
// everything due — this deletes it once every enabled, non-draft post is
// *confirmed* sent (status_id set). Zero enabled posts leaves the row
// alone (see 'no_posts' status).
//
// Requires status_id IS NOT NULL, not just row existence: a claim in
// flight for up to STALE_CLAIM_SECONDS isn't "done" yet — counting it
// would delete the entry before resolution, and since sendForInstance
// only reads the queue, that account would silently never receive the
// post.
export function deleteCompletedSignupQueueEntries(): void {
  db.prepare(`
    DELETE FROM onboarding_signup_queue
    WHERE EXISTS (
      SELECT 1 FROM onboarding_posts op
      WHERE op.instance_id = onboarding_signup_queue.instance_id AND op.enabled = 1 AND op.is_draft = 0
    )
    AND NOT EXISTS (
      SELECT 1 FROM onboarding_posts op
      WHERE op.instance_id = onboarding_signup_queue.instance_id AND op.enabled = 1 AND op.is_draft = 0
        AND NOT EXISTS (
          SELECT 1 FROM onboarding_post_sends ops
          WHERE ops.onboarding_post_id = op.id AND ops.account_id = onboarding_signup_queue.account_id
            AND ops.status_id IS NOT NULL
        )
    )
  `).run()
}

// Manual removal (e.g. dismissing a spam signup) — the only other exit
// from this table is the age-based GC sweep above.
export function deleteSignupQueueEntry(id: number, instanceId: string): boolean {
  const result = db.prepare('DELETE FROM onboarding_signup_queue WHERE id = ? AND instance_id = ?').run(id, instanceId)
  return result.changes > 0
}

// Removes any queued signup by account_id, called the moment the scanner
// actions an account — it must never be onboarded, and this saves the
// send tick a per-account fetch to discover why.
export function deleteSignupQueueEntriesForAccount(instanceId: string, accountId: string): number {
  const result = db.prepare(
    'DELETE FROM onboarding_signup_queue WHERE instance_id = ? AND account_id = ?'
  ).run(instanceId, accountId)
  return result.changes
}

export type WelcomeStatus = { state: 'welcomed' } | { state: 'waiting'; reason: string | null }

// Each account's welcome so far: welcomed once Mastodon confirmed any welcome
// post to it, else waiting while it's still queued. Accounts in neither are left out.
export function welcomeStatusForAccounts(instanceId: string, accountIds: string[]): Map<string, WelcomeStatus> {
  const result = new Map<string, WelcomeStatus>()
  if (accountIds.length === 0) return result
  const ids = JSON.stringify(accountIds)
  const queued = db.prepare(
    'SELECT account_id, last_skip_reason FROM onboarding_signup_queue WHERE instance_id = ? AND account_id IN (SELECT value FROM json_each(?))'
  ).all(instanceId, ids) as { account_id: string; last_skip_reason: string | null }[]
  for (const q of queued) result.set(q.account_id, { state: 'waiting', reason: q.last_skip_reason })
  const welcomed = db.prepare(
    `SELECT DISTINCT account_id FROM onboarding_post_sends
     WHERE instance_id = ? AND status_id IS NOT NULL AND account_id IN (SELECT value FROM json_each(?))`
  ).all(instanceId, ids) as { account_id: string }[]
  for (const w of welcomed) result.set(w.account_id, { state: 'welcomed' })
  return result
}
