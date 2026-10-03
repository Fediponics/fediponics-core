import db from './client.js'
import { newId } from './ids.js'
import { resolvePreferredOrLatestToken } from './tokens.js'
import type { Token } from './sessions.js'
import { safeJsonParse, isStringArray } from './json-helpers.js'
import { nowUnix } from './time.js'

export interface IftasListEntry {
  list_id: string
  domain: string
  severity: string
  reject_media: boolean
  reject_reports: boolean
  public_comment: string | null
  obfuscate: boolean
  first_seen_at: number
  last_seen_at: number
  removed_at: number | null
}

interface RawIftasListEntry extends Omit<IftasListEntry, 'reject_media' | 'reject_reports' | 'obfuscate'> {
  reject_media: number
  reject_reports: number
  obfuscate: number
}

function parseEntry(row: RawIftasListEntry): IftasListEntry {
  return { ...row, reject_media: !!row.reject_media, reject_reports: !!row.reject_reports, obfuscate: !!row.obfuscate }
}

// A row as parsed straight off the source CSV, before it's compared against
// what's already stored.
export interface IftasSourceRow {
  domain: string
  severity: string
  reject_media: boolean
  reject_reports: boolean
  public_comment: string | null
  obfuscate: boolean
}

export function getActiveIftasEntries(listId: string): IftasListEntry[] {
  const rows = db.prepare(
    'SELECT * FROM iftas_list_entries WHERE list_id = ? AND removed_at IS NULL'
  ).all(listId) as RawIftasListEntry[]
  return rows.map(parseEntry)
}

// True if `domain` is still active on some *other* list this instance is
// currently subscribed to (enabled), besides `excludingListId`. Used when a
// domain drops off one list to check whether it's genuinely retracted from
// this instance's perspective, or merely retracted from that one list while
// still justified by another the instance also subscribes to (e.g. Omnibus
// drops it but the admin is separately subscribed to DNI, which still lists
// it) — in which case it should not be suggested for removal.
export function isDomainStillActiveOnOtherSubscribedList(instanceId: string, domain: string, excludingListId: string): boolean {
  const row = db.prepare(`
    SELECT 1 FROM iftas_subscriptions s
    JOIN iftas_list_entries e ON e.list_id = s.list_id
    WHERE s.instance_id = ? AND s.enabled = 1 AND s.list_id != ? AND e.domain = ? AND e.removed_at IS NULL
    LIMIT 1
  `).get(instanceId, excludingListId, domain)
  return !!row
}

export function getIftasEntry(listId: string, domain: string): IftasListEntry | null {
  const row = db.prepare(
    'SELECT * FROM iftas_list_entries WHERE list_id = ? AND domain = ?'
  ).get(listId, domain) as RawIftasListEntry | undefined
  return row ? parseEntry(row) : null
}

export interface IftasListStats {
  entryCount: number
  lastFetchedAt: number | null
  lastError: string | null
}

export function getIftasListStats(listId: string): IftasListStats {
  const { count } = db.prepare(
    'SELECT COUNT(*) as count FROM iftas_list_entries WHERE list_id = ? AND removed_at IS NULL'
  ).get(listId) as { count: number }
  // lastFetchedAt deliberately only looks at successful attempts: it drives
  // the due-check in iftas-tick.ts, and a failed attempt (IFTAS down, a
  // network blip) must not push that 24h out: it should just make the list
  // eligible to retry on the very next tick instead of getting stuck with no
  // cached entries for a full day.
  const lastSuccess = db.prepare(
    'SELECT fetched_at FROM iftas_list_refresh_log WHERE list_id = ? AND error IS NULL ORDER BY id DESC LIMIT 1'
  ).get(listId) as { fetched_at: number } | undefined
  const lastAttempt = db.prepare(
    'SELECT error FROM iftas_list_refresh_log WHERE list_id = ? ORDER BY id DESC LIMIT 1'
  ).get(listId) as { error: string | null } | undefined
  return { entryCount: count, lastFetchedAt: lastSuccess?.fetched_at ?? null, lastError: lastAttempt?.error ?? null }
}

// getIftasListStats only ever reads the single latest row and the single
// latest *successful* row (both ORDER BY id DESC LIMIT 1) — nothing reads
// anything older than that, anywhere. Left as a plain append-only log, this
// table would grow forever (one global tick × 6 lists = 6+ rows/day) for
// zero benefit, so every insert prunes down to just those two rows (they
// coincide into one row once the latest attempt itself succeeds).
export function recordIftasRefresh(listId: string, addedCount: number, removedCount: number, error: string | null = null): void {
  const tx = db.transaction(() => {
    db.prepare(
      'INSERT INTO iftas_list_refresh_log (list_id, added_count, removed_count, error) VALUES (?, ?, ?, ?)'
    ).run(listId, addedCount, removedCount, error)
    db.prepare(`
      DELETE FROM iftas_list_refresh_log
      WHERE list_id = ?
        AND id NOT IN (SELECT id FROM iftas_list_refresh_log WHERE list_id = ? ORDER BY id DESC LIMIT 1)
        AND id NOT IN (SELECT id FROM iftas_list_refresh_log WHERE list_id = ? AND error IS NULL ORDER BY id DESC LIMIT 1)
    `).run(listId, listId, listId)
  })
  tx()
}

// Reconciles the stored snapshot for a list against a freshly-fetched set of
// rows: new domains are inserted, still-present domains have last_seen_at
// bumped (and a reappearing domain has removed_at cleared), and previously
// active domains missing from `freshRows` get removed_at stamped now rather
// than deleted: that stamp is what iftas-sync.ts reads to raise a retraction.
export function diffAndApplyIftasEntries(listId: string, freshRows: IftasSourceRow[]): { added: IftasListEntry[]; removed: IftasListEntry[] } {
  const now = nowUnix()
  const fresh = new Map(freshRows.map((r) => [r.domain, r]))
  const existing = new Map(getActiveIftasEntries(listId).map((e) => [e.domain, e]))

  const added: IftasListEntry[] = []
  const removed: IftasListEntry[] = []

  const upsert = db.prepare(`
    INSERT INTO iftas_list_entries (list_id, domain, severity, reject_media, reject_reports, public_comment, obfuscate, first_seen_at, last_seen_at, removed_at)
    VALUES (@list_id, @domain, @severity, @reject_media, @reject_reports, @public_comment, @obfuscate, @now, @now, NULL)
    ON CONFLICT (list_id, domain) DO UPDATE SET
      severity = excluded.severity,
      reject_media = excluded.reject_media,
      reject_reports = excluded.reject_reports,
      public_comment = excluded.public_comment,
      obfuscate = excluded.obfuscate,
      last_seen_at = @now,
      removed_at = NULL
  `)
  const markRemoved = db.prepare(
    'UPDATE iftas_list_entries SET removed_at = ? WHERE list_id = ? AND domain = ?'
  )

  const tx = db.transaction(() => {
    // Iterates the deduplicated `fresh` map, not the raw `freshRows` array:
    // a domain appearing twice in one export (a data-quality slip on IFTAS's
    // end) would otherwise get pushed to `added` once per occurrence,
    // inflating the added_count an admin sees in the refresh log.
    for (const row of fresh.values()) {
      upsert.run({
        list_id: listId,
        domain: row.domain,
        severity: row.severity,
        reject_media: row.reject_media ? 1 : 0,
        reject_reports: row.reject_reports ? 1 : 0,
        public_comment: row.public_comment,
        obfuscate: row.obfuscate ? 1 : 0,
        now,
      })
      if (!existing.has(row.domain)) {
        added.push({ ...row, list_id: listId, first_seen_at: now, last_seen_at: now, removed_at: null })
      }
    }
    for (const entry of existing.values()) {
      if (!fresh.has(entry.domain)) {
        markRemoved.run(now, listId, entry.domain)
        removed.push({ ...entry, removed_at: now })
      }
    }
  })
  tx()

  return { added, removed }
}

export interface IftasSubscription {
  instance_id: string
  list_id: string
  enabled: boolean
  auto_apply: boolean
  updated_at: number
}

interface RawIftasSubscription extends Omit<IftasSubscription, 'enabled' | 'auto_apply'> {
  enabled: number
  auto_apply: number
}

function parseSubscription(row: RawIftasSubscription): IftasSubscription {
  return { ...row, enabled: !!row.enabled, auto_apply: !!row.auto_apply }
}

export function getIftasSubscriptions(instanceId: string): IftasSubscription[] {
  const rows = db.prepare(
    'SELECT * FROM iftas_subscriptions WHERE instance_id = ?'
  ).all(instanceId) as RawIftasSubscription[]
  return rows.map(parseSubscription)
}

export function getIftasSubscribedInstanceIds(listId: string): string[] {
  const rows = db.prepare(
    'SELECT instance_id FROM iftas_subscriptions WHERE list_id = ? AND enabled = 1'
  ).all(listId) as { instance_id: string }[]
  return rows.map((r) => r.instance_id)
}

export function setIftasSubscription(instanceId: string, listId: string, opts: { enabled: boolean; autoApply: boolean }): IftasSubscription {
  // updated_at is bound explicitly on both the insert and conflict paths —
  // leaving it to the column's DEFAULT (unixepoch()) on first insert while
  // binding nowUnix() only on conflict would split the same column between
  // the DB's clock and the app server's clock depending on which path ran.
  const now = nowUnix()
  db.prepare(`
    INSERT INTO iftas_subscriptions (instance_id, list_id, enabled, auto_apply, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (instance_id, list_id) DO UPDATE SET
      enabled = excluded.enabled,
      auto_apply = excluded.auto_apply,
      updated_at = excluded.updated_at
  `).run(instanceId, listId, opts.enabled ? 1 : 0, opts.autoApply ? 1 : 0, now)
  const row = db.prepare(
    'SELECT * FROM iftas_subscriptions WHERE instance_id = ? AND list_id = ?'
  ).get(instanceId, listId) as RawIftasSubscription
  return parseSubscription(row)
}

export type IftasActionKind = 'new' | 'retraction'
export type IftasActionStatus = 'pending' | 'applied' | 'dismissed'

export interface IftasDomainAction {
  id: string
  instance_id: string
  list_ids: string[]
  domain: string
  kind: IftasActionKind
  status: IftasActionStatus
  suggested_severity: string | null
  suggested_public_comment: string | null
  conflict_note: string | null
  applied_severity: string | null
  applied_public_comment: string | null
  mastodon_block_id: string | null
  created_at: number
  resolved_at: number | null
  resolved_by: string | null
  // Why the most recent auto-apply attempt failed, if it did: cleared on a
  // successful resolve. Not set for a rate-limit pause (self-healing, not a
  // per-domain problem) or the duplicate-block 422 (which resolves cleanly).
  last_error: string | null
  // Carried from the source IftasListEntry at creation time so a manual
  // approve can send exactly what auto-apply would have (see applyBlock in
  // iftas-sync.ts) instead of a weaker domain/severity/public_comment-only block.
  reject_media: boolean
  reject_reports: boolean
  obfuscate: boolean
  // Resolved as 'applied' because the block was already there, not made by us.
  adopted_existing: boolean
}

interface RawIftasDomainAction extends Omit<IftasDomainAction, 'list_ids' | 'kind' | 'status' | 'reject_media' | 'reject_reports' | 'obfuscate' | 'adopted_existing'> {
  list_ids: string
  kind: string
  status: string
  reject_media: number
  reject_reports: number
  obfuscate: number
  adopted_existing: number
}

function parseAction(row: RawIftasDomainAction): IftasDomainAction {
  return {
    ...row,
    list_ids: safeJsonParse(row.list_ids, isStringArray, 'list_ids') ?? [],
    kind: row.kind as IftasActionKind,
    status: row.status as IftasActionStatus,
    reject_media: !!row.reject_media,
    reject_reports: !!row.reject_reports,
    obfuscate: !!row.obfuscate,
    adopted_existing: !!row.adopted_existing,
  }
}

export interface CreateIftasDomainActionOptions {
  instanceId: string
  listIds: string[]
  domain: string
  kind: IftasActionKind
  suggestedSeverity?: string | null
  suggestedPublicComment?: string | null
  conflictNote?: string | null
  // For a retraction, the live Mastodon block id to delete on approval,
  // looked up by iftas-sync.ts at the time the retraction is raised.
  mastodonBlockId?: string | null
  rejectMedia?: boolean
  rejectReports?: boolean
  obfuscate?: boolean
}

export function createIftasDomainAction(opts: CreateIftasDomainActionOptions): IftasDomainAction {
  const id = newId()
  db.prepare(`
    INSERT INTO iftas_domain_actions (id, instance_id, list_ids, domain, kind, status, suggested_severity, suggested_public_comment, conflict_note, mastodon_block_id, reject_media, reject_reports, obfuscate)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, opts.instanceId, JSON.stringify(opts.listIds), opts.domain, opts.kind,
    opts.suggestedSeverity ?? null, opts.suggestedPublicComment ?? null, opts.conflictNote ?? null, opts.mastodonBlockId ?? null,
    opts.rejectMedia ? 1 : 0, opts.rejectReports ? 1 : 0, opts.obfuscate ? 1 : 0,
  )
  return getIftasDomainActionById(opts.instanceId, id)!
}

export function getIftasDomainActionById(instanceId: string, id: string): IftasDomainAction | null {
  const row = db.prepare(
    'SELECT * FROM iftas_domain_actions WHERE instance_id = ? AND id = ?'
  ).get(instanceId, id) as RawIftasDomainAction | undefined
  return row ? parseAction(row) : null
}

// `limit` caps a first-time subscribe to a large list (thousands of pending
// suggestions with auto-apply off) from returning one unbounded payload the
// UI would have to render in a single unvirtualized list: see
// getIftasDomainActionsCountForInstance for the total the UI needs to show
// "showing the first N of TOTAL".
export function getIftasDomainActionsForInstance(instanceId: string, status?: IftasActionStatus, limit?: number): IftasDomainAction[] {
  let rows: unknown[]
  if (status && limit) {
    rows = db.prepare('SELECT * FROM iftas_domain_actions WHERE instance_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?').all(instanceId, status, limit)
  } else if (status) {
    rows = db.prepare('SELECT * FROM iftas_domain_actions WHERE instance_id = ? AND status = ? ORDER BY created_at DESC').all(instanceId, status)
  } else if (limit) {
    rows = db.prepare('SELECT * FROM iftas_domain_actions WHERE instance_id = ? ORDER BY created_at DESC LIMIT ?').all(instanceId, limit)
  } else {
    rows = db.prepare('SELECT * FROM iftas_domain_actions WHERE instance_id = ? ORDER BY created_at DESC').all(instanceId)
  }
  return (rows as RawIftasDomainAction[]).map(parseAction)
}

export function getIftasDomainActionsCountForInstance(instanceId: string, status?: IftasActionStatus): number {
  const row = status
    ? db.prepare('SELECT COUNT(*) as count FROM iftas_domain_actions WHERE instance_id = ? AND status = ?').get(instanceId, status)
    : db.prepare('SELECT COUNT(*) as count FROM iftas_domain_actions WHERE instance_id = ?').get(instanceId)
  return (row as { count: number }).count
}

// Resolved actions (applied or dismissed, automatic or manual) since `since`,
// newest first: the activity log. Older rows stay in the table regardless,
// since the sync still reads them to know what's already been decided.
export function getIftasActivityForInstance(instanceId: string, since: number, limit: number): IftasDomainAction[] {
  const rows = db.prepare(`
    SELECT * FROM iftas_domain_actions
    WHERE instance_id = ? AND status != 'pending' AND resolved_at >= ?
    ORDER BY resolved_at DESC, created_at DESC LIMIT ?
  `).all(instanceId, since, limit)
  return (rows as RawIftasDomainAction[]).map(parseAction)
}

export function getIftasActivityCountForInstance(instanceId: string, since: number): number {
  const row = db.prepare(
    "SELECT COUNT(*) as count FROM iftas_domain_actions WHERE instance_id = ? AND status != 'pending' AND resolved_at >= ?"
  ).get(instanceId, since) as { count: number }
  return row.count
}

// Domains this instance has fully resolved and has no open pending action
// for: a domain already sitting in the review queue still flows through
// the fan-out again (to pick up a merge from another subscribed list, or a
// retry after a rate-limit pause), it just won't be re-queued or re-applied
// once a human (or a completed auto-apply) has actually decided it.
//
// Deliberately keyed on "no pending row exists" rather than "the latest row
// isn't pending" or "any row isn't pending": a domain can accumulate more
// than one row over its lifetime (e.g. applied, then later retracted, which
// raises a brand new row rather than reusing the old one), so checking only
// the single most recent row, or worse, whether *any* row is non-pending,
// would either miss older resolved rows or, for the retraction case,
// wrongly treat a domain with a fresh pending retraction as resolved just
// because it also has an older 'applied' row.
export function getDomainsWithResolvedAction(instanceId: string, domains: string[]): Set<string> {
  if (domains.length === 0) return new Set()
  const placeholders = domains.map(() => '?').join(',')
  const rows = db.prepare(
    `SELECT domain FROM iftas_domain_actions
     WHERE instance_id = ? AND domain IN (${placeholders})
     GROUP BY domain
     HAVING SUM(status = 'pending') = 0`
  ).all(instanceId, ...domains) as { domain: string }[]
  return new Set(rows.map((r) => r.domain))
}

// Domains whose only outstanding action is a pending 'new' suggestion — the
// one case the sync fan-out (applyOneNewEntry in iftas-sync.ts) can resolve
// without ever reading Mastodon's live domain-block/allow state: it just
// merges local list metadata into the existing suggestion and, if eligible,
// applies it. An untouched domain (no row at all) or one with a pending
// *retraction* both still need live state (a retraction falls through to
// the same check a brand-new domain gets), so neither counts here. Lets
// iftas-sync.ts skip the ~8,000-record live-state fetch entirely when every
// unresolved entry in a batch is one of these — the common steady-state of
// "the review queue just has stuff sitting in it" — instead of paying for
// it on every 30-minute tick regardless of whether anything could change.
export function getDomainsWithPendingNewOnly(instanceId: string, domains: string[]): Set<string> {
  if (domains.length === 0) return new Set()
  const placeholders = domains.map(() => '?').join(',')
  const rows = db.prepare(
    `SELECT domain FROM iftas_domain_actions
     WHERE instance_id = ? AND domain IN (${placeholders}) AND status = 'pending' AND kind = 'new'`
  ).all(instanceId, ...domains) as { domain: string }[]
  return new Set(rows.map((r) => r.domain))
}

// A domain can only have one pending action open at a time (per instance):
// used by the fan-out to avoid re-queueing a domain that's already awaiting
// review, and to find what to re-check when a retraction comes in.
export function getPendingIftasActionForDomain(instanceId: string, domain: string): IftasDomainAction | null {
  const row = db.prepare(
    "SELECT * FROM iftas_domain_actions WHERE instance_id = ? AND domain = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1"
  ).get(instanceId, domain) as RawIftasDomainAction | undefined
  return row ? parseAction(row) : null
}

// Most recent action masto-admin itself applied for this domain: the record
// a retraction is checked against (was this our block, still unmodified?).
export function getLatestAppliedIftasActionForDomain(instanceId: string, domain: string): IftasDomainAction | null {
  const row = db.prepare(
    "SELECT * FROM iftas_domain_actions WHERE instance_id = ? AND domain = ? AND status = 'applied' ORDER BY created_at DESC LIMIT 1"
  ).get(instanceId, domain) as RawIftasDomainAction | undefined
  return row ? parseAction(row) : null
}

export interface ResolveIftasDomainActionOptions {
  status: IftasActionStatus
  resolvedBy: string | null
  mastodonBlockId?: string | null
  appliedSeverity?: string | null
  appliedPublicComment?: string | null
  adoptedExisting?: boolean
}

// Merges another source list into an already-pending 'new' action instead of
// creating a duplicate: used when a domain shows up on more than one
// subscribed list before the first suggestion has been reviewed. The comment
// travels with whichever severity wins, so the review queue never shows an
// upgraded severity next to a comment that no longer explains it.
export function mergeIftasPendingAction(
  instanceId: string, id: string, listIds: string[], suggestedSeverity: string | null, suggestedPublicComment: string | null,
): void {
  db.prepare(
    'UPDATE iftas_domain_actions SET list_ids = ?, suggested_severity = ?, suggested_public_comment = ? WHERE instance_id = ? AND id = ?'
  ).run(JSON.stringify(listIds), suggestedSeverity, suggestedPublicComment, instanceId, id)
}

// Flags a still-pending action with a conflict note without resolving it,
// used when a duplicate-block 422 reveals, after the fact, that the domain
// is already blocked at a weaker severity than intended (see applyBlock in
// iftas-sync.ts): Mastodon's create endpoint can't upgrade an existing
// block, so this needs the same human review the proactive "already blocked
// at a lower severity" conflict gets, rather than silently accepting the
// weaker block as if there were nothing to look at.
export function flagIftasActionConflict(instanceId: string, id: string, note: string): void {
  db.prepare(
    'UPDATE iftas_domain_actions SET conflict_note = ? WHERE instance_id = ? AND id = ?'
  ).run(note, instanceId, id)
}

export function resolveIftasDomainAction(instanceId: string, id: string, opts: ResolveIftasDomainActionOptions): void {
  db.prepare(`
    UPDATE iftas_domain_actions
    SET status = ?, resolved_at = ?, resolved_by = ?, mastodon_block_id = ?, applied_severity = ?, applied_public_comment = ?, adopted_existing = ?, last_error = NULL
    WHERE instance_id = ? AND id = ?
  `).run(opts.status, nowUnix(), opts.resolvedBy, opts.mastodonBlockId ?? null, opts.appliedSeverity ?? null, opts.appliedPublicComment ?? null, opts.adoptedExisting ? 1 : 0, instanceId, id)
}

// Flips a dismissed action back to pending: the only way back, since
// getDomainsWithResolvedAction treats a dismissed domain with no pending row
// as fully, permanently resolved. Restricted to 'dismissed' in the WHERE
// clause: reopening an 'applied' action wouldn't make sense (it already
// changed live Mastodon state; use the domain_blocks API or a fresh
// retraction for that), and this stays a harmless no-op if someone races it.
export function reopenIftasDomainAction(instanceId: string, id: string): void {
  db.prepare(`
    UPDATE iftas_domain_actions SET status = 'pending', resolved_at = NULL, resolved_by = NULL
    WHERE instance_id = ? AND id = ? AND status = 'dismissed'
  `).run(instanceId, id)
}

// Records why the most recent auto-apply attempt for this (still-pending)
// action failed: surfaced in the review queue so a stuck domain doesn't
// look identical to one that simply hasn't been reviewed yet.
export function recordIftasActionError(instanceId: string, id: string, message: string): void {
  db.prepare(
    'UPDATE iftas_domain_actions SET last_error = ? WHERE instance_id = ? AND id = ?'
  ).run(message, instanceId, id)
}

// Dedup for the "your IFTAS sync is failing" notification (see
// notify(kind: 'iftas_sync_error') in iftas-sync.ts): a persistently broken
// instance (revoked token, instance down) would otherwise fire this on
// every single tick. Returns true if it's been long enough since the last
// notification (or there's never been one) to send another.
const SYNC_ERROR_NOTIFY_COOLDOWN_SECONDS = 24 * 60 * 60

export function shouldNotifyIftasSyncError(instanceId: string): boolean {
  const row = db.prepare(
    'SELECT last_notified_at FROM iftas_sync_error_state WHERE instance_id = ?'
  ).get(instanceId) as { last_notified_at: number } | undefined
  if (!row) return true
  return nowUnix() - row.last_notified_at >= SYNC_ERROR_NOTIFY_COOLDOWN_SECONDS
}

export function markIftasSyncErrorNotified(instanceId: string): void {
  const now = nowUnix()
  db.prepare(`
    INSERT INTO iftas_sync_error_state (instance_id, last_notified_at) VALUES (?, ?)
    ON CONFLICT (instance_id) DO UPDATE SET last_notified_at = excluded.last_notified_at
  `).run(instanceId, now)
}

// IFTAS's own pinned token: independent of the bot scanner's
// bot_scanner_config.preferred_token_id, which it used to (silently) borrow.
// Falls back to whichever token for the instance was created most recently,
// same rule as the scanner and onboarding (resolvePreferredOrLatestToken).
export function getIftasPreferredTokenId(instanceId: string): string | null {
  const row = db.prepare(
    'SELECT preferred_token_id FROM iftas_instance_config WHERE instance_id = ?'
  ).get(instanceId) as { preferred_token_id: string | null } | undefined
  return row?.preferred_token_id ?? null
}

export function setIftasPreferredToken(instanceId: string, tokenId: string | null): void {
  db.prepare(`
    INSERT INTO iftas_instance_config (instance_id, preferred_token_id) VALUES (?, ?)
    ON CONFLICT (instance_id) DO UPDATE SET preferred_token_id = excluded.preferred_token_id
  `).run(instanceId, tokenId)
}

export function getIftasEffectiveToken(instanceId: string): Token | null {
  return resolvePreferredOrLatestToken(instanceId, getIftasPreferredTokenId(instanceId))
}

// Lightweight "we're currently pausing on Mastodon's rate limit" signal,
// surfaced in the Subscriptions tab so an admin can tell that state apart
// from "nothing left to sync": see notifyIftasSyncError for the equivalent
// on hard failures. Per-instance, not per-list: the token budget it tracks
// is shared by every list this instance syncs.
export function getIftasRateLimitPausedAt(instanceId: string): number | null {
  const row = db.prepare(
    'SELECT rate_limited_at FROM iftas_instance_config WHERE instance_id = ?'
  ).get(instanceId) as { rate_limited_at: number | null } | undefined
  return row?.rate_limited_at ?? null
}

export function recordIftasRateLimitPause(instanceId: string): void {
  const now = nowUnix()
  db.prepare(`
    INSERT INTO iftas_instance_config (instance_id, rate_limited_at) VALUES (?, ?)
    ON CONFLICT (instance_id) DO UPDATE SET rate_limited_at = excluded.rate_limited_at
  `).run(instanceId, now)
}

// Called once a run gets through fetching live domain state without needing
// to pause: there's no row to touch (and thus nothing to clear) for an
// instance that has never hit the limit, so this is a safe no-op for it.
export function clearIftasRateLimitPause(instanceId: string): void {
  db.prepare(
    'UPDATE iftas_instance_config SET rate_limited_at = NULL WHERE instance_id = ?'
  ).run(instanceId)
}

// Remembers domains an instance's retraction check couldn't run for (its
// live-domain-state fetch failed) so retryPendingIftasRetractions can pick
// them back up on a later tick — see 006-iftas-pending-retractions.ts for why
// this can't just wait for the next refresh's `removed` diff.
export function addPendingIftasRetractions(listId: string, instanceId: string, domains: string[]): void {
  if (domains.length === 0) return
  const insert = db.prepare(
    'INSERT OR IGNORE INTO iftas_pending_retractions (list_id, instance_id, domain) VALUES (?, ?, ?)'
  )
  const tx = db.transaction((doms: string[]) => {
    for (const domain of doms) insert.run(listId, instanceId, domain)
  })
  tx(domains)
}

export function getPendingIftasRetractionInstanceIds(listId: string): string[] {
  const rows = db.prepare(
    'SELECT DISTINCT instance_id FROM iftas_pending_retractions WHERE list_id = ?'
  ).all(listId) as { instance_id: string }[]
  return rows.map((r) => r.instance_id)
}

export function getPendingIftasRetractionDomains(listId: string, instanceId: string): string[] {
  const rows = db.prepare(
    'SELECT domain FROM iftas_pending_retractions WHERE list_id = ? AND instance_id = ?'
  ).all(listId, instanceId) as { domain: string }[]
  return rows.map((r) => r.domain)
}

export function clearPendingIftasRetractions(listId: string, instanceId: string): void {
  db.prepare(
    'DELETE FROM iftas_pending_retractions WHERE list_id = ? AND instance_id = ?'
  ).run(listId, instanceId)
}
