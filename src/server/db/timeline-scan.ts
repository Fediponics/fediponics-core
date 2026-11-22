import db from './client.js'
import { newId } from './ids.js'
import { nowUnix } from './time.js'
import {
  DEFAULT_SCAN_SCOPE, RAISED_REPORT_LIMIT_HOURS, REPORTS_PER_HOUR, canonicalGroups, normalizeGroups, resolveRuleMode,
  type RuleCondition, type RuleMode, type RuleStats, type ScanScope, type TimelineScanRule,
} from '../../shared/timeline-scan-rules.js'
import {
  ERASED_CREDENTIAL, signOutTokenIfUnneeded, readCredential, registerPinnableFeature, tokenHasLiveSession,
} from './tokens.js'
import { tokenHasScope } from '../../shared/scope.js'
import {
  TIMELINE_SCAN_MATCH_RETENTION_DAYS, TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE, TIMELINE_SCAN_REPORTED_MATCH_RETENTION_DAYS,
} from '../../shared/timeline-scan-retention.js'

// Timeline scan (plans/TIMELINE_SCAN_PLAN.md). Tables: migration 027.
registerPinnableFeature({
  table: 'timeline_scan_config',
  label: 'Timeline scan',
  isActive: (instanceId) => getRow(instanceId)?.enabled === 1,
  fallsBackToLatest: false,
  keepsToken: (instanceId) => getRow(instanceId)?.ephemeral_token_mode !== 1,
})

// ── Access: experimental, so off unless TIMELINE_SCAN_ENABLED=1; a deployment can set its own rule ──

let accessHook: ((instanceId: string) => boolean) | null = null

export function setTimelineScanAccessHook(fn: ((instanceId: string) => boolean) | null): void {
  accessHook = fn
}

export function hasTimelineScanAccess(instanceId: string): boolean {
  return accessHook ? accessHook(instanceId) : process.env.TIMELINE_SCAN_ENABLED === '1'
}

// Lets go of the account of every instance that lost access, as the pin
// would otherwise keep its token stored. Returns those instances.
export function releaseTimelineScanWithoutAccess(): string[] {
  const ids = (db.prepare('SELECT instance_id FROM timeline_scan_config WHERE preferred_token_id IS NOT NULL').pluck().all() as string[])
    .filter((id) => !hasTimelineScanAccess(id))
  for (const id of ids) releaseTimelineScanAccount(id)
  return ids
}

// ── Config and account ──

export interface TimelineScanConfig {
  instance_id: string
  enabled: boolean
  enabled_by: string | null
  enabled_at: number | null
  // The chosen account, whether or not its token is still stored.
  account_username: string | null
  ephemeral_token_mode: boolean
  stream_status: string | null
  stream_error: string | null
  stream_updated_at: number | null
  posts_seen: number
  posts_seen_since: number | null
  scope: ScanScope
  // The hourly report limit in effect now; raised until report_limit_until, by report_limit_by (a label).
  report_limit: number
  report_limit_until: number | null
  report_limit_by: string | null
}

type ConfigRow = Omit<TimelineScanConfig, 'enabled' | 'ephemeral_token_mode' | 'report_limit'> & {
  enabled: number
  ephemeral_token_mode: number
  preferred_token_id: string | null
  report_limit: number | null
}

function ensureConfigRow(instanceId: string): void {
  db.prepare('INSERT OR IGNORE INTO timeline_scan_config (instance_id) VALUES (?)').run(instanceId)
}

function getRow(instanceId: string): ConfigRow | undefined {
  return db.prepare('SELECT * FROM timeline_scan_config WHERE instance_id = ?').get(instanceId) as ConfigRow | undefined
}

type LimitRow = Pick<ConfigRow, 'report_limit' | 'report_limit_until'>
const isRaised = (row: LimitRow | undefined): row is LimitRow & { report_limit: number } =>
  row?.report_limit != null && row.report_limit_until != null && row.report_limit_until > nowUnix()

// Just the hourly report limit in effect, for the stream to read on each report.
export function getReportLimit(instanceId: string): number {
  const row = db.prepare('SELECT report_limit, report_limit_until FROM timeline_scan_config WHERE instance_id = ?').get(instanceId) as LimitRow | undefined
  return isRaised(row) ? row.report_limit : REPORTS_PER_HOUR
}

export function getTimelineScanConfig(instanceId: string): TimelineScanConfig {
  const row = getRow(instanceId)
  const raised = isRaised(row)
  return {
    report_limit: raised ? row.report_limit : REPORTS_PER_HOUR,
    report_limit_until: raised ? row.report_limit_until : null,
    report_limit_by: raised && row.report_limit_by ? appUserLabel(row.report_limit_by) : null,
    instance_id: instanceId,
    enabled: row?.enabled === 1,
    enabled_by: row?.enabled_by ?? null,
    enabled_at: row?.enabled_at ?? null,
    account_username: row?.account_username ?? null,
    ephemeral_token_mode: row?.ephemeral_token_mode === 1,
    stream_status: row?.stream_status ?? null,
    stream_error: row?.stream_error ?? null,
    stream_updated_at: row?.stream_updated_at ?? null,
    posts_seen: row?.posts_seen ?? 0,
    posts_seen_since: row?.posts_seen_since ?? null,
    scope: row?.scope ?? DEFAULT_SCAN_SCOPE,
  }
}

// Clears the posts-seen count: a different stream has a different rate. Each
// rule's counts measured the old stream, so they start again, and reporting
// rules go back to review only, as a new version so an open editor sees the
// change. Returns how many rules stopped reporting.
export function setTimelineScanScope(instanceId: string, scope: ScanScope): number {
  ensureConfigRow(instanceId)
  return db.transaction(() => {
    const changed = db.prepare('UPDATE timeline_scan_config SET scope = ?, posts_seen = 0, posts_seen_since = NULL WHERE instance_id = ? AND scope != ?')
      .run(scope, instanceId, scope).changes > 0
    if (!changed) return 0
    const stopped = db.prepare("SELECT COUNT(*) FROM timeline_scan_rules WHERE instance_id = ? AND mode = 'report'").pluck().get(instanceId) as number
    db.prepare(`UPDATE timeline_scan_rules SET mode = 'review', posts_checked = 0, posts_matched = 0, updated_at = ${NEXT_VERSION}
      WHERE instance_id = ?`).run(nowUnix(), instanceId)
    return stopped
  })()
}

// False for a stream the scope change hasn't replaced yet: its counts measured the old scope.
function scopeIs(instanceId: string, scope: ScanScope): boolean {
  return db.prepare('SELECT scope FROM timeline_scan_config WHERE instance_id = ?').pluck().get(instanceId) === scope
}

// Raises the hourly report limit for RAISED_REPORT_LIMIT_HOURS, or puts it back (limit null).
export function setTimelineScanReportLimit(instanceId: string, limit: number | null, by: string | null): void {
  ensureConfigRow(instanceId)
  db.prepare('UPDATE timeline_scan_config SET report_limit = ?, report_limit_until = ?, report_limit_by = ? WHERE instance_id = ?')
    .run(limit, limit === null ? null : nowUnix() + RAISED_REPORT_LIMIT_HOURS * 3600, limit === null ? null : by, instanceId)
}

export function setTimelineScanEnabled(instanceId: string, enabled: boolean, by: string | null): void {
  ensureConfigRow(instanceId)
  db.prepare('UPDATE timeline_scan_config SET enabled = ?, enabled_by = ?, enabled_at = ? WHERE instance_id = ?')
    .run(enabled ? 1 : 0, by, nowUnix(), instanceId)
}

export function setTimelineScanEphemeral(instanceId: string, on: boolean): void {
  ensureConfigRow(instanceId)
  db.prepare('UPDATE timeline_scan_config SET ephemeral_token_mode = ? WHERE instance_id = ?').run(on ? 1 : 0, instanceId)
}

interface TokenRow { id: string; access_token: string; scope: string | null; username: string | null }
type UsableToken = TokenRow & { accessToken: string }

// The newest matching sign-in token that can still be used: not erased,
// downgraded or unreadable.
function usableToken(where: string, ...params: unknown[]): UsableToken | null {
  const rows = db.prepare(
    `SELECT id, access_token, scope, username FROM tokens
     WHERE ${where} AND access_token != '${ERASED_CREDENTIAL}' AND scope IS NOT NULL ORDER BY created_at DESC`
  ).all(...params) as TokenRow[]
  for (const row of rows) {
    const accessToken = readCredential(row.access_token)
    if (accessToken) return { ...row, accessToken }
  }
  return null
}

export function isUsableTimelineScanToken(instanceId: string, tokenId: string): boolean {
  return usableToken('id = ? AND instance_id = ?', tokenId, instanceId) !== null
}

// The chosen account's token. In ephemeral mode, sign-out deletes it, so the
// account's next sign-in is picked up instead.
function chosenToken(instanceId: string, row: ConfigRow | undefined): UsableToken | null {
  if (!row) return null
  let token = row.preferred_token_id ? usableToken('id = ? AND instance_id = ?', row.preferred_token_id, instanceId) : null
  if (!token && row.ephemeral_token_mode === 1 && row.account_username) {
    token = usableToken('instance_id = ? AND lower(username) = lower(?)', instanceId, row.account_username)
    if (token) db.prepare('UPDATE timeline_scan_config SET preferred_token_id = ? WHERE instance_id = ?').run(token.id, instanceId)
  }
  return token
}

export interface TimelineScanAccount {
  token_id: string | null
  username: string | null
  can_report: boolean
  // Someone is signed in with the token, which ephemeral mode requires.
  signed_in: boolean
}

export function getTimelineScanAccount(instanceId: string): TimelineScanAccount {
  const row = getRow(instanceId)
  const token = chosenToken(instanceId, row)
  return {
    token_id: token?.id ?? null,
    username: token?.username ?? row?.account_username ?? null,
    can_report: tokenHasScope(token?.scope, 'write:reports'),
    signed_in: token ? tokenHasLiveSession(token.id) : false,
  }
}

// Returns the token it stopped using, for the caller to delete if nothing else needs it.
// Choosing no account switches timeline scan off.
export function setTimelineScanAccount(instanceId: string, tokenId: string | null): string | null {
  ensureConfigRow(instanceId)
  const previous = getRow(instanceId)?.preferred_token_id ?? null
  const username = tokenId
    ? (db.prepare('SELECT username FROM tokens WHERE id = ?').get(tokenId) as { username: string | null } | undefined)?.username ?? null
    : null
  db.prepare(
    `UPDATE timeline_scan_config SET preferred_token_id = ?, account_username = ?, stream_status = NULL, stream_error = NULL,
       enabled = CASE WHEN ? IS NULL THEN 0 ELSE enabled END WHERE instance_id = ?`
  ).run(tokenId, username, tokenId, instanceId)
  return previous && previous !== tokenId ? previous : null
}

// Switches timeline scan off and forgets its account, deleting the token if
// nothing else keeps it and nobody is signed in with it.
export function releaseTimelineScanAccount(instanceId: string): void {
  const previous = setTimelineScanAccount(instanceId, null)
  if (previous) signOutTokenIfUnneeded(instanceId, previous)
}

export interface Connection {
  instanceId: string
  instanceUrl: string
  accessToken: string
  tokenId: string
  username: string | null
  canReport: boolean
}

// What timeline scan runs as now. None in ephemeral mode while nobody is signed in with the token.
export function getConnection(instanceId: string): Connection | null {
  const row = getRow(instanceId)
  const token = chosenToken(instanceId, row)
  if (!row || !token) return null
  if (row.ephemeral_token_mode === 1 && !tokenHasLiveSession(token.id)) return null
  const instance = db.prepare('SELECT instance_url FROM instances WHERE id = ?').get(instanceId) as { instance_url: string } | undefined
  if (!instance) return null
  return {
    instanceId, instanceUrl: instance.instance_url, accessToken: token.accessToken, tokenId: token.id,
    username: token.username, canReport: tokenHasScope(token.scope, 'write:reports'),
  }
}

// Instances the worker should be streaming: with access, switched on
// and with a usable account. A different token or scope means reconnecting.
export function listActiveStreams(): { instanceId: string; tokenId: string; scope: ScanScope }[] {
  const rows = db.prepare('SELECT instance_id, scope FROM timeline_scan_config WHERE enabled = 1').all() as { instance_id: string; scope: ScanScope }[]
  return rows.flatMap((r) => {
    const conn = hasTimelineScanAccess(r.instance_id) ? getConnection(r.instance_id) : null
    return conn ? [{ instanceId: r.instance_id, tokenId: conn.tokenId, scope: r.scope }] : []
  })
}

export function setStreamStatus(instanceId: string, status: string, error: string | null = null): void {
  db.prepare('UPDATE timeline_scan_config SET stream_status = ?, stream_error = ?, stream_updated_at = ? WHERE instance_id = ?')
    .run(status, error, nowUnix(), instanceId)
}

export function addPostsSeen(instanceId: string, scope: ScanScope, n: number): void {
  if (!scopeIs(instanceId, scope)) return
  db.prepare(
    `UPDATE timeline_scan_config SET posts_seen = posts_seen + ?, posts_seen_since = COALESCE(posts_seen_since, ?)
     WHERE instance_id = ?`
  ).run(n, nowUnix(), instanceId)
}

// ── Rules ──

type RuleRow = {
  id: string; instance_id: string; name: string; enabled: number; mode: string; groups: string
  report_comment: string; forward: number; posts_checked: number; posts_matched: number; updated_at: number
}

export type StoredRule = TimelineScanRule & RuleStats & { updated_at: number }

// updated_at doubles as the rule's version for edit conflicts, so it always
// moves forward, even for two saves in the same second. Takes the time as its one parameter.
const NEXT_VERSION = 'MAX(?, updated_at + 1)'

function parseRule(row: RuleRow): StoredRule {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
    mode: row.mode === 'report' ? 'report' : 'review',
    groups: JSON.parse(row.groups) as RuleCondition[][],
    report_comment: row.report_comment,
    forward: row.forward === 1,
    posts_checked: row.posts_checked,
    posts_matched: row.posts_matched,
    updated_at: row.updated_at,
  }
}

export function listRules(instanceId: string): StoredRule[] {
  return (db.prepare('SELECT * FROM timeline_scan_rules WHERE instance_id = ? ORDER BY created_at, rowid').all(instanceId) as RuleRow[]).map(parseRule)
}

export function getRule(instanceId: string, ruleId: string): StoredRule | null {
  const row = db.prepare('SELECT * FROM timeline_scan_rules WHERE id = ? AND instance_id = ?').get(ruleId, instanceId) as RuleRow | undefined
  return row ? parseRule(row) : null
}

export interface RuleInput { name: string; enabled: boolean; mode: RuleMode; groups: RuleCondition[][]; report_comment: string; forward: boolean }

// counts: where its counts start, from a dry run on recent posts (see resolveRuleMode).
export function createRule(instanceId: string, input: RuleInput, createdBy: string | null, counts: RuleStats = { posts_checked: 0, posts_matched: 0 }): string {
  const id = newId()
  const now = nowUnix()
  db.prepare(
    `INSERT INTO timeline_scan_rules (id, instance_id, name, enabled, mode, groups, report_comment, forward, posts_checked, posts_matched,
       created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, instanceId, input.name, input.enabled ? 1 : 0, input.mode, canonicalGroups(input.groups), input.report_comment,
    input.forward ? 1 : 0, counts.posts_checked, counts.posts_matched, createdBy, now, now)
  return id
}

export type RuleUpdate =
  | { rule: StoredRule; backToReview: boolean }
  | { error: string; conflict: boolean }

// Decides the mode and counts (see resolveRuleMode) and saves in one
// transaction, so the decision is made on the rule it updates. New conditions
// start the counts again, from `sample` if there's one. expectedUpdatedAt, when
// given, is the version the edit started from: a newer save in between is a
// conflict. acceptBroad: a moderator accepted a share over the limit. null if
// there's no such rule.
interface RuleUpdateOptions { expectedUpdatedAt?: number | null; sample?: RuleStats | null; acceptBroad?: boolean }

export function updateRule(
  instanceId: string, ruleId: string, input: RuleInput, { expectedUpdatedAt = null, sample = null, acceptBroad = false }: RuleUpdateOptions = {},
): RuleUpdate | null {
  return db.transaction((): RuleUpdate | null => {
    const saved = getRule(instanceId, ruleId)
    if (!saved) return null
    if (expectedUpdatedAt !== null && saved.updated_at !== expectedUpdatedAt) {
      return { error: 'Someone else changed this rule since you opened it. Cancel and open it again to see their changes.', conflict: true }
    }
    const decision = resolveRuleMode(saved, input, sample, acceptBroad)
    if (input.mode === 'report' && decision.blocker) return { error: decision.blocker, conflict: false }
    const rule: StoredRule = { ...saved, ...input, groups: normalizeGroups(input.groups), mode: decision.mode, ...decision.counts }
    rule.updated_at = db.prepare(
      `UPDATE timeline_scan_rules SET name = ?, enabled = ?, mode = ?, report_comment = ?, forward = ?,
         posts_checked = ?, posts_matched = ?, groups = ?, updated_at = ${NEXT_VERSION}
       WHERE id = ? AND instance_id = ? RETURNING updated_at`
    ).pluck().get(
      rule.name, rule.enabled ? 1 : 0, rule.mode, rule.report_comment, rule.forward ? 1 : 0,
      rule.posts_checked, rule.posts_matched, JSON.stringify(rule.groups), nowUnix(), ruleId, instanceId,
    ) as number
    return { rule, backToReview: saved.mode === 'report' && rule.mode === 'review' && input.mode === 'report' }
  })()
}

// Counts the stream collected under a version of a rule (its updated_at).
// They're dropped if the rule has been saved since: a save can set new counts
// (new conditions, a dry run, a scope change), which these would add to twice.
export type RuleCounts = RuleStats & { version: number }

export function addRuleCounts(instanceId: string, counts: Map<string, RuleCounts>): void {
  const add = db.prepare(`UPDATE timeline_scan_rules SET posts_checked = posts_checked + ?, posts_matched = posts_matched + ?
    WHERE id = ? AND instance_id = ? AND updated_at = ?`)
  db.transaction(() => {
    for (const [id, c] of counts) add.run(c.posts_checked, c.posts_matched, id, instanceId, c.version)
  })()
}

export function deleteRule(instanceId: string, ruleId: string): boolean {
  return db.prepare('DELETE FROM timeline_scan_rules WHERE id = ? AND instance_id = ?').run(ruleId, instanceId).changes > 0
}

// ── Matched posts ──

export type PostState = 'pending' | 'failed' | 'reported' | 'duplicate' | 'dismissed'
// Which posts a list shows. 'review' is the queue: undecided and not deleted.
export type PostFilter = 'review' | 'reported' | 'dismissed' | 'all'

const FILTER_SQL: Record<PostFilter, string> = {
  review: "state IN ('pending', 'failed') AND status_deleted_at IS NULL",
  reported: "state IN ('reported', 'duplicate')",
  dismissed: "state = 'dismissed'",
  all: '1',
}

export interface PostRuleMatch { rule_id: string; rule_name: string; matched_group: number }

export interface PostEntry {
  id: number
  status_id: string
  status_url: string | null
  account_id: string | null
  account_acct: string | null
  text_snapshot: string | null
  state: PostState
  report_id: string | null
  report_rule_id: string | null
  reported_at: number | null
  error: string | null
  decided_by: string | null
  decided_by_label: string | null
  decided_at: number | null
  status_deleted_at: number | null
  edited_at: number | null
  created_at: number
  rules: PostRuleMatch[]
}

export interface PostInput {
  instanceId: string
  statusId: string
  statusUrl: string | null
  accountId: string | null
  accountAcct: string | null
  text: string
}

export const TEXT_SNAPSHOT_MAX = 2000
// One report per account a day, however many rules or moderators flag it.
export const REPORT_DEDUPE_SECONDS = 24 * 60 * 60

// Saves a matched post, or updates it when an edit matches again. Returns the
// rules that matched it for the first time. A dismissed post that a new rule
// now matches goes back to review: editing a harmless post into spam is a trick.
// Null when the instance no longer exists.
export function upsertPost(input: PostInput, matches: PostRuleMatch[]): { id: number; state: PostState; newRuleIds: string[] } | null {
  return db.transaction((): { id: number; state: PostState; newRuleIds: string[] } | null => {
    const text = input.text.slice(0, TEXT_SNAPSHOT_MAX)
    const now = nowUnix()
    const existing = db.prepare('SELECT id, state FROM timeline_scan_posts WHERE instance_id = ? AND status_id = ?')
      .get(input.instanceId, input.statusId) as { id: number; state: PostState } | undefined
    let id: number
    let state: PostState
    let known = new Set<string>()
    if (existing) {
      id = existing.id
      state = existing.state
      known = new Set((db.prepare('SELECT rule_id FROM timeline_scan_post_rules WHERE post_id = ?').all(id) as { rule_id: string }[])
        .map((r) => r.rule_id))
    } else {
      // Only while the instance exists: a stream finishing a post as its instance is deleted mustn't leave rows behind.
      const inserted = db.prepare(
        `INSERT INTO timeline_scan_posts (instance_id, status_id, status_url, account_id, account_acct, text_snapshot, state, created_at)
         SELECT ?, ?, ?, ?, ?, ?, 'pending', ? WHERE EXISTS (SELECT 1 FROM instances WHERE id = ?)`
      ).run(input.instanceId, input.statusId, input.statusUrl, input.accountId, input.accountAcct, text, now, input.instanceId)
      if (inserted.changes === 0) return null
      id = Number(inserted.lastInsertRowid)
      state = 'pending'
    }
    const fresh = matches.filter((m) => !known.has(m.rule_id))
    const add = db.prepare('INSERT INTO timeline_scan_post_rules (post_id, rule_id, rule_name, matched_group) VALUES (?, ?, ?, ?)')
    for (const m of fresh) add.run(id, m.rule_id, m.rule_name, m.matched_group)

    if (existing) {
      if (state === 'dismissed' && fresh.length > 0) {
        state = 'pending'
        db.prepare('UPDATE timeline_scan_posts SET state = ?, decided_by = NULL, decided_at = NULL WHERE id = ?').run(state, id)
      }
      // The latest text, but only where text is still kept: an undecided post, or a
      // decided one whose text hasn't been removed yet. Dismissed posts and pruned
      // reported posts keep none.
      db.prepare(
        `UPDATE timeline_scan_posts SET status_url = ?, edited_at = ?,
           text_snapshot = CASE WHEN state IN ('pending', 'failed') OR (state != 'dismissed' AND text_snapshot IS NOT NULL) THEN ? ELSE NULL END
         WHERE id = ?`
      ).run(input.statusUrl, now, text, id)
    }
    return { id, state, newRuleIds: fresh.map((m) => m.rule_id) }
  })()
}

export interface PostStatePatch {
  state: PostState
  reportId?: string | null
  reportRuleId?: string | null
  error?: string | null
  decidedBy?: string | null
}

export function setPostState(instanceId: string, id: number, patch: PostStatePatch): void {
  const now = nowUnix()
  db.prepare(
    `UPDATE timeline_scan_posts SET state = @state, report_id = @reportId, report_rule_id = @reportRuleId,
       reported_at = CASE WHEN @state = 'reported' THEN @now ELSE reported_at END, error = @error,
       decided_by = COALESCE(@decidedBy, decided_by), decided_at = CASE WHEN @decidedBy IS NULL THEN decided_at ELSE @now END,
       text_snapshot = CASE WHEN @state = 'dismissed' THEN NULL ELSE text_snapshot END
     WHERE instance_id = @instanceId AND id = @id`
  ).run({
    state: patch.state, reportId: patch.reportId ?? null, reportRuleId: patch.reportRuleId ?? null, error: patch.error ?? null,
    decidedBy: patch.decidedBy ?? null, now, instanceId, id,
  })
}

export function accountReportedRecently(instanceId: string, accountId: string): boolean {
  return db.prepare(
    "SELECT 1 FROM timeline_scan_posts WHERE instance_id = ? AND account_id = ? AND state = 'reported' AND reported_at >= ? LIMIT 1"
  ).get(instanceId, accountId, nowUnix() - REPORT_DEDUPE_SECONDS) !== undefined
}

// A test run can find a post the stream already reported.
export function statusReported(instanceId: string, statusId: string): boolean {
  return db.prepare("SELECT 1 FROM timeline_scan_posts WHERE instance_id = ? AND status_id = ? AND state = 'reported' LIMIT 1")
    .get(instanceId, statusId) !== undefined
}

type PostRow = Omit<PostEntry, 'rules' | 'decided_by_label'>

// "@user@host" from the app user's first sign-in; the bare id when they have none.
function appUserLabel(appUserId: string): string {
  const row = db.prepare(
    `SELECT t.username, i.instance_url FROM tokens t JOIN instances i ON i.id = t.instance_id
     WHERE t.app_user_id = ? ORDER BY t.created_at ASC LIMIT 1`
  ).get(appUserId) as { username: string | null; instance_url: string } | undefined
  if (!row?.username) return appUserId
  let host = row.instance_url
  try { host = new URL(row.instance_url).hostname } catch { /* keep as-is */ }
  return `@${row.username}@${host}`
}

function withRules(instanceId: string, rows: PostRow[]): PostEntry[] {
  if (rows.length === 0) return []
  // In the rules' own order (listRules), as the stream checks them; deleted rules last.
  const rules = db.prepare(
    `SELECT m.post_id, m.rule_id, m.rule_name, m.matched_group FROM timeline_scan_post_rules m
     LEFT JOIN timeline_scan_rules r ON r.id = m.rule_id AND r.instance_id = ?
     WHERE m.post_id IN (${rows.map(() => '?').join(',')}) ORDER BY r.id IS NULL, r.created_at, r.rowid, m.rule_id`
  ).all(instanceId, ...rows.map((r) => r.id)) as (PostRuleMatch & { post_id: number })[]
  const labels = new Map<string, string>()
  return rows.map((r) => {
    if (r.decided_by && !labels.has(r.decided_by)) labels.set(r.decided_by, appUserLabel(r.decided_by))
    return {
      ...r,
      decided_by_label: r.decided_by ? labels.get(r.decided_by)! : null,
      rules: rules.filter((m) => m.post_id === r.id).map(({ post_id: _, ...m }) => m),
    }
  })
}

const POST_COLUMNS = `id, status_id, status_url, account_id, account_acct, text_snapshot, state, report_id, report_rule_id,
  reported_at, error, decided_by, decided_at, status_deleted_at, edited_at, created_at`

export function getPost(instanceId: string, id: number): PostEntry | null {
  const row = db.prepare(`SELECT ${POST_COLUMNS} FROM timeline_scan_posts WHERE instance_id = ? AND id = ?`).get(instanceId, id) as PostRow | undefined
  return row ? withRules(instanceId, [row])[0] : null
}

// Newest first.
export function listPosts(instanceId: string, opts: { filter?: PostFilter; limit?: number } = {}): PostEntry[] {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 200)
  return withRules(instanceId, db.prepare(
    `SELECT ${POST_COLUMNS} FROM timeline_scan_posts WHERE instance_id = ? AND ${FILTER_SQL[opts.filter ?? 'all']}
     ORDER BY id DESC LIMIT ?`
  ).all(instanceId, limit) as PostRow[])
}

// The review and dismissed filters have partial indexes (migration 033), so their counts stay small.
export function countPosts(instanceId: string, filter: PostFilter): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM timeline_scan_posts WHERE instance_id = ? AND ${FILTER_SQL[filter]}`)
    .get(instanceId) as { n: number }).n
}

// The author deleted the post, so its text goes too.
export function markStatusDeleted(instanceId: string, statusId: string): void {
  db.prepare(
    `UPDATE timeline_scan_posts SET status_deleted_at = ?, text_snapshot = NULL
     WHERE instance_id = ? AND status_id = ? AND status_deleted_at IS NULL`
  ).run(nowUnix(), instanceId, statusId)
}

// Their rule rows go with them (ON DELETE CASCADE).
function deletePosts(where: string, params: Record<string, unknown>): void {
  db.prepare(`DELETE FROM timeline_scan_posts WHERE ${where}`).run(params)
}

export function pruneTimelineScanPosts(now = nowUnix()): void {
  const textCutoff = now - TIMELINE_SCAN_MATCH_RETENTION_DAYS * 86400
  deletePosts("state != 'reported' AND created_at < @cutoff", { cutoff: textCutoff })
  db.prepare("UPDATE timeline_scan_posts SET text_snapshot = NULL WHERE state = 'reported' AND created_at < ? AND text_snapshot IS NOT NULL")
    .run(textCutoff)
  deletePosts("state = 'reported' AND created_at < @cutoff", { cutoff: now - TIMELINE_SCAN_REPORTED_MATCH_RETENTION_DAYS * 86400 })
  const instances = db.prepare('SELECT DISTINCT instance_id FROM timeline_scan_posts').all() as { instance_id: string }[]
  for (const { instance_id } of instances) trimPosts(instance_id)
}

// The id of the nth newest post that wasn't reported (0 is the newest): the posts trimPosts caps.
function nthNewestUnreported(instanceId: string, n: number): number | undefined {
  return (db.prepare(
    "SELECT id FROM timeline_scan_posts WHERE instance_id = ? AND state != 'reported' ORDER BY id DESC LIMIT 1 OFFSET ?"
  ).get(instanceId, n) as { id: number } | undefined)?.id
}

// True at or over the cap, so new matches push the oldest out at the next trim.
// All posts minus reported ones: both counts come from indexes alone, which matters as the page polls this.
export function atMatchLimit(instanceId: string, keep = TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE): boolean {
  return (db.prepare(
    `SELECT (SELECT COUNT(*) FROM timeline_scan_posts WHERE instance_id = @instanceId)
          - (SELECT COUNT(*) FROM timeline_scan_posts WHERE instance_id = @instanceId AND state = 'reported') AS n`
  ).get({ instanceId }) as { n: number }).n >= keep
}

// Keeps only the newest posts that weren't reported, so a broad rule can't fill the disk.
export function trimPosts(instanceId: string, keep = TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE): void {
  const cutoff = nthNewestUnreported(instanceId, keep)
  if (cutoff !== undefined) deletePosts("instance_id = @instanceId AND state != 'reported' AND id <= @cutoff", { instanceId, cutoff })
}

// Keeps reported posts: they record the reports filed and back the 24-hour dedupe.
export function clearPosts(instanceId: string): void {
  deletePosts("instance_id = @instanceId AND state != 'reported'", { instanceId })
}
