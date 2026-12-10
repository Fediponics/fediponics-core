import db from './client.js'
import { encrypt, decrypt } from '../encryption.js'
import { instanceAppSecretContext, instanceSettingContext } from './encryption-contexts.js'
import { newId } from './ids.js'
import { nowUnix } from './time.js'
import { escapeLikePattern } from './like-utils.js'
import { ERASED_CREDENTIAL, storedTokenSql } from './tokens.js'
import { ensureScannerConfigRow, resetSignalBaselineIfUnsaved } from './scanner-config.js'
import { runInstanceCreatedHooks, runInstanceActivatedHooks, type ActivationContext } from '../instance-hooks.js'

// All known per-instance setting keys. Adding a new key here makes it visible
// to TypeScript at every call site. If the key holds a secret, also add it to
// SENSITIVE_INSTANCE_KEYS below so it is encrypted at rest.
export type InstanceSettingKey =
  | 'ipqs_api_key'
  | 'abuseipdb_api_key'
  | 'ipqs_enabled'
  | 'abuseipdb_enabled'
  | 'ip_reputation_vendor'
  | 'sfs_region'
  | 'signup_mode'
  // Shared by the bot scanner and onboarding features: both react
  // independently to the same Mastodon admin webhook subscription, so the
  // secret itself is modeled as an instance-wide credential, not owned by
  // either feature (see create-app.ts's /webhooks/:instanceId handler).
  | 'webhook_secret'

export const SENSITIVE_INSTANCE_KEYS: ReadonlySet<InstanceSettingKey> = new Set<InstanceSettingKey>(['ipqs_api_key', 'abuseipdb_api_key', 'webhook_secret'])

export interface Instance {
  id: string
  instance_url: string
  client_id: string | null
  client_secret: string | null
  oauth_state: string | null
  registered_scope: string | null
  // The app registered before the last re-registration; see mastodon-revoke.ts.
  prev_client_id?: string | null
  prev_client_secret?: string | null
}

export interface InstanceListItem {
  instance_id: string
  instance_url: string
  created_at: number
  // Users holding a token; signed-out rows aren't counted.
  user_count: number
  signed_out_count: number
  activated_at: number | null
  last_sign_in_failure: string | null
  turned_away_reason: string | null
  scanner_enabled: boolean
  timeline_scan_enabled: boolean
  active_users: number | null
}

export interface InstanceDetail {
  instance_id: string
  instance_url: string
  created_at: number
  notes: string | null
  active_users: number | null
  active_users_updated_at: number | null
  has_credentials: boolean
  // First completed sign-in; null if nobody has finished one.
  activated_at: number | null
  sign_in_started_at: number | null
  sign_in_failures: number
  // A sign-in error code, such as invite_required or oauth_cancelled.
  last_sign_in_failure: string | null
  last_sign_in_failure_at: number | null
  // The last time staff were turned away; later failures don't overwrite it.
  turned_away_at: number | null
  turned_away_reason: string | null
  users: {
    token_id: string
    username: string | null
    display_name: string | null
    mastodon_role: string | null
    app_user_id: string | null
    app_role: string | null
    created_at: number | null
    // Signed out: no token stored, only the row linking them to their app user.
    signed_out: boolean
  }[]
}

export interface InstanceStats {
  total_instances: number
  scanner_instances: number
  total_active_users: number
  scanner_active_users: number
}

export function getInstanceStats(): InstanceStats {
  return db.prepare(`
    SELECT
      COUNT(DISTINCT i.id) AS total_instances,
      COUNT(DISTINCT CASE WHEN s.enabled = 1 THEN i.id END) AS scanner_instances,
      COALESCE(SUM(i.active_users), 0) AS total_active_users,
      COALESCE(SUM(CASE WHEN s.enabled = 1 THEN i.active_users END), 0) AS scanner_active_users
    FROM instances i
    LEFT JOIN bot_scanner_config s ON s.instance_id = i.id
  `).get() as InstanceStats
}

export function listInstances(opts: { search?: string; limit?: number; offset?: number; sort?: 'active_users' | 'scanner' | 'timeline_scan' } = {}): { instances: InstanceListItem[]; total: number } {
  const { search, limit = 50, offset = 0, sort } = opts
  // LOWER() on both sides rather than relying on SQLite's default
  // case-insensitive LIKE — that default doesn't hold on Postgres, whose
  // LIKE is case-sensitive (see DATABASE_PORTABILITY_PLAN.md). LOWER(?)
  // rather than pre-lowering in JS: SQLite's LOWER() is ASCII-only while
  // JS's toLowerCase() is Unicode-aware, so applying the same LOWER() to
  // both sides keeps them consistent (see like-utils.ts).
  const where = search ? "WHERE LOWER(i.instance_url) LIKE LOWER(?) ESCAPE '\\'" : ''
  const searchParam = search ? [`%${escapeLikePattern(search)}%`] : []
  const orderBy = sort === 'active_users'
    ? 'ORDER BY (i.active_users IS NULL), i.active_users DESC, i.created_at DESC'
    : sort === 'scanner'
    ? 'ORDER BY COALESCE(s.enabled, 0) DESC, i.created_at DESC'
    : sort === 'timeline_scan'
    ? 'ORDER BY COALESCE(ts.enabled, 0) DESC, i.created_at DESC'
    : 'ORDER BY i.created_at DESC'
  const { c: total } = db.prepare(`SELECT COUNT(*) as c FROM instances i ${where}`).get(...searchParam) as { c: number }
  const rows = db.prepare(`
    SELECT i.id AS instance_id, i.instance_url, i.created_at,
           COUNT(CASE WHEN ${storedTokenSql('t')} THEN 1 END) AS user_count,
           COUNT(t.id) - COUNT(CASE WHEN ${storedTokenSql('t')} THEN 1 END) AS signed_out_count,
           i.activated_at, i.last_sign_in_failure, i.turned_away_reason,
           COALESCE(s.enabled, 0) AS scanner_enabled,
           COALESCE(ts.enabled, 0) AS timeline_scan_enabled,
           i.active_users
    FROM instances i
    LEFT JOIN tokens t ON t.instance_id = i.id
    LEFT JOIN bot_scanner_config s ON s.instance_id = i.id
    LEFT JOIN timeline_scan_config ts ON ts.instance_id = i.id
    ${where}
    GROUP BY i.id
    ${orderBy}
    LIMIT ? OFFSET ?
  `).all(...searchParam, limit, offset) as (Omit<InstanceListItem, 'scanner_enabled' | 'timeline_scan_enabled'> & { scanner_enabled: number; timeline_scan_enabled: number })[]
  const instances: InstanceListItem[] = rows.map(r => ({
    ...r, scanner_enabled: r.scanner_enabled === 1, timeline_scan_enabled: r.timeline_scan_enabled === 1,
  }))
  return { instances, total }
}

export function getInstanceDetail(instanceId: string): InstanceDetail | null {
  const inst = db.prepare(`
    SELECT id, instance_url, created_at, notes, active_users, active_users_updated_at, client_id, activated_at,
           sign_in_started_at, sign_in_failures, last_sign_in_failure, last_sign_in_failure_at,
           turned_away_at, turned_away_reason
    FROM instances WHERE id = ?
  `).get(instanceId) as {
      id: string; instance_url: string; created_at: number; notes: string | null
      active_users: number | null; active_users_updated_at: number | null; client_id: string | null
      activated_at: number | null; sign_in_started_at: number | null; sign_in_failures: number
      last_sign_in_failure: string | null; last_sign_in_failure_at: number | null
      turned_away_at: number | null; turned_away_reason: string | null
    } | undefined
  if (!inst) return null
  const users = db.prepare(`
    SELECT t.id AS token_id, t.username, t.display_name, t.role AS mastodon_role,
           t.app_user_id, t.created_at, aur.role AS app_role, t.access_token = ? AS signed_out
    FROM tokens t
    LEFT JOIN app_user_roles aur ON aur.app_user_id = t.app_user_id
    WHERE t.instance_id = ?
    ORDER BY t.username
  `).all(ERASED_CREDENTIAL, instanceId) as (Omit<InstanceDetail['users'][number], 'signed_out'> & { signed_out: number })[]
  return {
    instance_id: inst.id, instance_url: inst.instance_url, created_at: inst.created_at,
    notes: inst.notes, active_users: inst.active_users, active_users_updated_at: inst.active_users_updated_at,
    has_credentials: !!inst.client_id, activated_at: inst.activated_at,
    sign_in_started_at: inst.sign_in_started_at, sign_in_failures: inst.sign_in_failures,
    last_sign_in_failure: inst.last_sign_in_failure, last_sign_in_failure_at: inst.last_sign_in_failure_at,
    turned_away_at: inst.turned_away_at, turned_away_reason: inst.turned_away_reason,
    users: users.map(u => ({ ...u, signed_out: u.signed_out === 1 })),
  }
}

export function recordSignInStarted(instanceId: string): void {
  db.prepare('UPDATE instances SET sign_in_started_at = ? WHERE id = ?').run(nowUnix(), instanceId)
}

// Failures that come after Mastodon confirmed a staff account: someone on a
// real server wanted in, so the instance is kept for the operator to see.
const TURNED_AWAY_FAILURES: ReadonlySet<string> = new Set(['invite_required', 'signup_closed'])

export function recordSignInFailure(instanceId: string, failCode: string): void {
  const turnedAway = TURNED_AWAY_FAILURES.has(failCode) ? 1 : 0
  db.prepare(`
    UPDATE instances SET sign_in_failures = sign_in_failures + 1, last_sign_in_failure = @failCode, last_sign_in_failure_at = @now,
      turned_away_at = CASE WHEN @turnedAway THEN @now ELSE turned_away_at END,
      turned_away_reason = CASE WHEN @turnedAway THEN @failCode ELSE turned_away_reason END
    WHERE id = @instanceId
  `).run({ failCode, now: nowUnix(), turnedAway, instanceId })
}

export function previousApp(row: Record<string, unknown>, instanceId: string): Pick<Instance, 'prev_client_id' | 'prev_client_secret'> {
  const rawSecret = row.prev_client_secret as string | null
  return {
    prev_client_id: (row.prev_client_id as string | null) || null,
    prev_client_secret: rawSecret ? decrypt(rawSecret, instanceAppSecretContext(instanceId)) : null,
  }
}

export function getInstanceById(instanceId: string): Instance | null {
  const row = db
    .prepare('SELECT * FROM instances WHERE id = ?')
    .get(instanceId) as Record<string, unknown> | undefined
  if (!row) return null
  const rawSecret = row.client_secret as string | null
  return {
    id: row.id as string,
    instance_url: row.instance_url as string,
    client_id: row.client_id as string,
    client_secret: rawSecret != null ? decrypt(rawSecret, instanceAppSecretContext(row.id as string)) : null,
    oauth_state: row.oauth_state as string | null,
    registered_scope: row.registered_scope as string | null,
    ...previousApp(row, row.id as string),
  }
}

export function getInstanceByUrl(instanceUrl: string): Instance | null {
  const row = db
    .prepare('SELECT * FROM instances WHERE instance_url = ?')
    .get(instanceUrl) as Record<string, unknown> | undefined
  if (!row) return null
  const rawSecret = row.client_secret as string | null
  return {
    id: row.id as string,
    instance_url: row.instance_url as string,
    client_id: row.client_id as string | null,
    client_secret: rawSecret != null ? decrypt(rawSecret, instanceAppSecretContext(row.id as string)) : null,
    oauth_state: row.oauth_state as string | null,
    registered_scope: row.registered_scope as string | null,
    ...previousApp(row, row.id as string),
  }
}

// Resolves the instance for a /webhooks/:instanceId request. New
// registrations use the UUID, but servers that registered before the id
// swap still POST the OLD numeric id, translated through
// instance_legacy_ids. Returns null for an unknown id in either form.
//
// A numeric param ALWAYS runs the same translation and then exactly one
// getInstanceById, whether or not it maps to a real instance, so response
// timing can't be used to probe which legacy ids are real.
export function getInstanceByWebhookParam(param: string): Instance | null {
  let id = param
  if (/^\d+$/.test(param)) {
    const hasLegacy = db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'instance_legacy_ids'`)
      .get()
    if (hasLegacy) {
      const row = db
        .prepare('SELECT new_id FROM instance_legacy_ids WHERE old_id = ?')
        .get(Number(param)) as { new_id: string } | undefined
      if (row) id = row.new_id
    }
  }
  return getInstanceById(id)
}

export function getInstanceIdByHostname(hostname: string): { id: string; instance_url: string } | null {
  return db
    .prepare('SELECT id, instance_url FROM instances WHERE instance_url = ?')
    .get(`https://${hostname.toLowerCase()}`) as { id: string; instance_url: string } | undefined ?? null
}

export function getAllInstanceUrls(): string[] {
  return (db.prepare('SELECT instance_url FROM instances').all() as { instance_url: string }[])
    .map(r => r.instance_url)
}

// Instances set up: the ones isInstanceActivated is true for.
export function getActivatedInstanceUrls(): string[] {
  return (db.prepare('SELECT instance_url FROM instances WHERE activated_at IS NOT NULL').all() as { instance_url: string }[])
    .map(r => r.instance_url)
}

export function insertInstance(instanceUrl: string, clientId: string, clientSecret: string, scope: string): Instance {
  const id = newId()
  setUpNewInstance(id, () => {
    db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret, registered_scope) VALUES (?, ?, ?, ?, ?)')
      .run(id, instanceUrl, clientId, encrypt(clientSecret, instanceAppSecretContext(id)), scope)
  })
  return getInstanceByUrl(instanceUrl)!
}

// Every step of creating an instance after `insertRow` writes its instances
// row. Seeds the scanner config now, not on first use, so it gets the defaults
// of the day it was created. Exported so test helpers create instances the same way.
export function setUpNewInstance(id: string, insertRow: () => void): void {
  db.transaction(() => {
    insertRow()
    ensureScannerConfigRow(id)
  })()
  runInstanceCreatedHooks(id)
}

export function isInstanceActivated(instanceId: string): boolean {
  return getInstanceActivatedAt(instanceId) != null
}

// Unix seconds of the first sign-in that activated the instance; null if nobody has yet.
export function getInstanceActivatedAt(instanceId: string): number | null {
  const row = db.prepare('SELECT activated_at FROM instances WHERE id = ?').get(instanceId) as { activated_at: number | null } | undefined
  return row?.activated_at ?? null
}

// True only for the sign-in that activates the instance for the first time.
// Its signal baselines move to that day's defaults unless something was
// already saved: the row may date from an abandoned sign-in long before, and
// an instance nobody has activated has no customer to give notice to.
export function markInstanceActivated(instanceId: string, context: ActivationContext = { linked: false }): boolean {
  const first = db.transaction(() => {
    const changed = db.prepare('UPDATE instances SET activated_at = ? WHERE id = ? AND activated_at IS NULL')
      .run(nowUnix(), instanceId).changes === 1
    if (changed) resetSignalBaselineIfUnsaved(instanceId)
    return changed
  })()
  if (first) runInstanceActivatedHooks(instanceId, context)
  return first
}

// Registered by an OAuth start that never completed, older than `olderThan`.
export function listAbandonedInstances(olderThan: number, limit: number): { id: string; instance_url: string }[] {
  return db.prepare(`
    SELECT i.id, i.instance_url FROM instances i
    WHERE i.activated_at IS NULL AND i.created_at < ? AND i.turned_away_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM tokens t WHERE t.instance_id = i.id)
      AND NOT EXISTS (SELECT 1 FROM pending_oauth_states p WHERE p.instance_id = i.id)
    ORDER BY i.created_at LIMIT ?
  `).all(olderThan, limit) as { id: string; instance_url: string }[]
}

export function updateInstanceCredentials(instanceId: string, clientId: string, clientSecret: string, scope: string): void {
  // Keeps the app being replaced, so tokens issued to it can still be revoked.
  db.prepare(`
    UPDATE instances SET
      prev_client_id = CASE WHEN client_id != '' AND client_id != ? THEN client_id ELSE prev_client_id END,
      prev_client_secret = CASE WHEN client_id != '' AND client_id != ? THEN client_secret ELSE prev_client_secret END,
      client_id = ?, client_secret = ?, registered_scope = ?
    WHERE id = ?
  `).run(clientId, clientId, clientId, encrypt(clientSecret, instanceAppSecretContext(instanceId)), scope, instanceId)
}

// Includes the previous OAuth app kept for revoking older tokens: with no
// tokens left there is nothing to revoke, so no app secret is kept.
export function clearInstanceCredentials(instanceId: string): boolean {
  const result = db.prepare(
    "UPDATE instances SET client_id = '', client_secret = '', prev_client_id = NULL, prev_client_secret = NULL WHERE id = ?"
  ).run(instanceId)
  return result.changes > 0
}

export function setInstanceNotes(instanceId: string, notes: string): boolean {
  const result = db.prepare('UPDATE instances SET notes = ? WHERE id = ?').run(notes, instanceId)
  return result.changes > 0
}

export function setInstanceActiveUsers(instanceId: string, count: number): boolean {
  const result = db.prepare('UPDATE instances SET active_users = ?, active_users_updated_at = ? WHERE id = ?').run(count, nowUnix(), instanceId)
  return result.changes > 0
}

// Seconds since the active_users figure was last refreshed, or null if it has
// never been fetched (or the instance doesn't exist). Callers use this to skip
// re-fetching a value that's still fresh.
export function getInstanceActiveUsersUpdatedAt(instanceId: string): number | null {
  const row = db.prepare('SELECT active_users_updated_at FROM instances WHERE id = ?')
    .get(instanceId) as { active_users_updated_at: number | null } | undefined
  return row?.active_users_updated_at ?? null
}

export function getInstanceSetting(instanceUrl: string, key: InstanceSettingKey): string | null {
  const row = db
    .prepare('SELECT value FROM instance_settings WHERE instance_url = ? AND key = ?')
    .get(instanceUrl, key) as { value: string } | undefined
  if (!row) return null
  return SENSITIVE_INSTANCE_KEYS.has(key) ? decrypt(row.value, instanceSettingContext(key, instanceUrl)) : row.value
}

export function setInstanceSetting(instanceUrl: string, key: InstanceSettingKey, value: string | null): void {
  if (value === null) {
    db.prepare('DELETE FROM instance_settings WHERE instance_url = ? AND key = ?').run(instanceUrl, key)
  } else {
    const stored = SENSITIVE_INSTANCE_KEYS.has(key) ? encrypt(value, instanceSettingContext(key, instanceUrl)) : value
    db.prepare(`
      INSERT INTO instance_settings (instance_url, key, value) VALUES (?, ?, ?)
      ON CONFLICT (instance_url, key) DO UPDATE SET value = excluded.value
    `).run(instanceUrl, key, stored)
  }
}
