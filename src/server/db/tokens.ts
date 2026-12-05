import db from './client.js'
import { decrypt, ENC_PREFIX } from '../encryption.js'
import type { Token } from './sessions.js'
import { SESSION_MAX_AGE_SECONDS, logSessionsEnded } from './sessions.js'
import { SENSITIVE_INSTANCE_KEYS, clearInstanceCredentials } from './instances.js'
import { nowUnix } from './time.js'
import { ensureScannerConfigRow } from './scanner-config.js'

export interface TokenSummary {
  id: string
  username: string | null
  display_name: string | null
  created_at: number
  scope: string
}

// An instance's tokens that can still be used, the preferred one first and
// then newest first. One whose credential was erased (see
// clearStoredCredential) keeps its row but is left out: it can't run a scan,
// so it must not be chosen, protected or offered either. Single source of
// truth for that rule.
//
// Lazy, so picking one token decrypts only until the first usable row, and a
// row that can't be decrypted is skipped rather than failing the others.
function* usableTokenRows(instanceId: string, preferredId: string | null, columns = '*'): Generator<Record<string, unknown> & { accessToken: string }> {
  const rows = db.prepare(`SELECT ${columns} FROM tokens WHERE instance_id = ? AND ${storedTokenSql()} ORDER BY (id = ?) DESC, created_at DESC`)
    .all(instanceId, preferredId) as Record<string, unknown>[]
  for (const row of rows) {
    const accessToken = readCredential(row.access_token as string)
    if (accessToken) yield { ...row, accessToken }
  }
}

// What clearStoredCredential leaves in place of a token: stored as is, not
// encrypted, so queries can skip erased rows without decrypting anything.
export const ERASED_CREDENTIAL = ''

// The only aliases that may be interpolated into SQL; never user input.
const TOKEN_ALIASES = ['tokens', 't'] as const
export type TokenAlias = typeof TOKEN_ALIASES[number]

export function assertTokenAlias(alias: TokenAlias): TokenAlias {
  if (!TOKEN_ALIASES.includes(alias)) throw new Error(`Unexpected tokens alias: ${alias}`)
  return alias
}

// SQL: the row still holds a token (it isn't signed out or erased).
export const storedTokenSql = (alias: TokenAlias = 'tokens') => `${assertTokenAlias(alias)}.access_token != '${ERASED_CREDENTIAL}'`

// Tokens on an instance that can still be revoked; signed-out rows don't count.
export function countStoredTokensForInstance(instanceId: string): number {
  return db.prepare(`SELECT COUNT(*) FROM tokens WHERE instance_id = ? AND ${storedTokenSql()}`).pluck().get(instanceId) as number
}

// '' = erased by clearStoredCredential; null = can't be decrypted.
export function readCredential(stored: string): string | null {
  try { return decrypt(stored) } catch { return null }
}

// Mastodon hands back an existing token for the same app, user and scopes,
// so a token from a refused sign-in may be one already stored here.
export function isStoredToken(instanceId: string, accessToken: string): boolean {
  for (const row of usableTokenRows(instanceId, null, 'access_token')) {
    if (row.accessToken === accessToken) return true
  }
  return false
}

// Which token id a feature should use: the pinned one if it is still usable,
// else the most recently created usable one for the instance.
function resolvePreferredOrLatestTokenId(instanceId: string, preferredId: string | null): string | null {
  return (usableTokenRows(instanceId, preferredId, 'id, access_token').next().value?.id as string | undefined) ?? null
}

// The same choice with the full (decrypted) row. Shared by the bot scanner
// and onboarding, so the mapping can't drift between them.
export function resolvePreferredOrLatestToken(instanceId: string, preferredId: string | null): Token | null {
  const row = usableTokenRows(instanceId, preferredId).next().value
  if (!row) return null
  return {
    id: row.id as string,
    instance_id: row.instance_id as string,
    access_token: row.accessToken,
    token_type: row.token_type as string,
    scope: row.scope as string,
    username: row.username as string | null,
    display_name: row.display_name as string | null,
    color: row.color as string | null,
    app_user_id: row.app_user_id as string | null,
    is_instance_admin: row.is_instance_admin as number | null,
  }
}

// Boot-time canary: confirms the just-loaded encryption key actually
// decrypts existing production data, not just that it's a well-formed
// 32-byte value. A self encrypt-then-decrypt round trip on a fresh string
// would NOT catch this — it's internally consistent by construction and
// always passes even with a completely wrong key. Checks tokens, instance
// client secrets, and sensitive instance_settings (everything
// migrateEncryptAtRest ever encrypts, see db/encryption-migration.ts) since
// a DB can hold an encrypted instance row with zero tokens (e.g. onboarding
// started but no completed OAuth login yet) — checking only `tokens` would
// let a wrong key pass boot undetected in that case. Skipped only when none
// of those tables have an encrypted row yet — a fresh install, which also
// means neither log line below appears.
export function verifyEncryptionKeyAgainstExistingData(): void {
  const sensitiveKeys = [...SENSITIVE_INSTANCE_KEYS]
  const row =
    (db.prepare('SELECT access_token AS value FROM tokens WHERE access_token LIKE ? ORDER BY created_at DESC LIMIT 1')
      .get(`${ENC_PREFIX}%`) as { value: string } | undefined) ??
    (db.prepare('SELECT client_secret AS value FROM instances WHERE client_secret LIKE ? ORDER BY created_at DESC LIMIT 1')
      .get(`${ENC_PREFIX}%`) as { value: string } | undefined) ??
    (db.prepare(
      `SELECT value FROM instance_settings WHERE key IN (${sensitiveKeys.map(() => '?').join(',')}) AND value LIKE ? LIMIT 1`
    ).get(...sensitiveKeys, `${ENC_PREFIX}%`) as { value: string } | undefined) ??
    // HMAC secrets (hmac-secret.ts): a wrong key would otherwise only fail on the first hash.
    (db.prepare('SELECT value FROM app_settings WHERE value LIKE ? LIMIT 1')
      .get(`${ENC_PREFIX}%`) as { value: string } | undefined)
  if (!row) return
  try {
    decrypt(row.value)
  } catch (err) {
    throw new Error(
      '[encryption] Resolved key failed to decrypt existing data — this is not the key that encrypted ' +
      `production rows. Refusing to start. (${err instanceof Error ? err.message : String(err)})`,
      { cause: err }
    )
  }
  console.log('[encryption] Canary passed — resolved key decrypts existing data')
}

// The bot scanner's effective token: preferred if still valid, else latest.
export function getLatestTokenForInstance(instanceId: string): Token | null {
  const config = db
    .prepare('SELECT preferred_token_id FROM bot_scanner_config WHERE instance_id = ?')
    .get(instanceId) as { preferred_token_id: string | null } | undefined
  return resolvePreferredOrLatestToken(instanceId, config?.preferred_token_id ?? null)
}

// The accounts a feature can be pinned to: usable tokens only, newest first.
export function getTokensForInstance(instanceId: string): TokenSummary[] {
  return [...usableTokenRows(instanceId, null)].map(row => ({
    id: row.id as string,
    username: row.username as string | null,
    display_name: row.display_name as string | null,
    created_at: row.created_at as number,
    scope: row.scope as string,
  }))
}

// Features that pin a token via a `preferred_token_id` column, plus how to
// tell whether that feature is live enough to also protect its unpinned
// "latest" fallback token (see getProtectedTokenIdsForInstance). One list
// drives clearPreferredTokenReferences and getProtectedTokenIdsForInstance,
// so a new pinnable feature needs only one new entry here.
export interface PinnableFeature {
  table: string
  // Names the feature where sign-out explains why a token is kept.
  label: string
  isActive(instanceId: string): boolean
  // False when the feature uses only its pin, never the latest token.
  fallsBackToLatest?: boolean
  // False when the feature's own setting lets sign-out delete its token.
  keepsToken?(instanceId: string): boolean
}

function isEnabledColumnSet(table: string, instanceId: string): boolean {
  const row = db.prepare(`SELECT enabled FROM ${table} WHERE instance_id = ?`).get(instanceId) as { enabled: number } | undefined
  return Boolean(row?.enabled)
}

const PINNABLE_FEATURES: PinnableFeature[] = [
  { table: 'bot_scanner_config', label: 'Bot scanner', isActive: (id) => isEnabledColumnSet('bot_scanner_config', id) },
  { table: 'onboarding_config', label: 'Onboarding', isActive: (id) => isEnabledColumnSet('onboarding_config', id) },
]

// For features outside core. Its table needs a preferred_token_id column.
export function registerPinnableFeature(feature: PinnableFeature): void {
  const i = PINNABLE_FEATURES.findIndex((f) => f.table === feature.table)
  if (i === -1) PINNABLE_FEATURES.push(feature)
  else PINNABLE_FEATURES[i] = feature
}

// Pins reference tokens by FK, so a pin to another instance's token would
// block that token's (and that instance's) deletion.
export function tokenBelongsToInstance(tokenId: string, instanceId: string): boolean {
  return db.prepare('SELECT 1 FROM tokens WHERE id = ? AND instance_id = ?').get(tokenId, instanceId) !== undefined
}

function clearPreferredTokenReferences(tokenId: string): void {
  for (const { table } of PINNABLE_FEATURES) {
    db.prepare(`UPDATE ${table} SET preferred_token_id = NULL WHERE preferred_token_id = ?`).run(tokenId)
  }
}

// Every token id that's protected for this instance: an explicit pin always
// counts, even while its feature is toggled off. Absent a pin, the unpinned
// "latest" fallback token is protected while its feature is active — most
// instances never visit a token picker and rely on that fallback, so
// treating "unpinned" as "unused" would break their live scans or posts at
// next logout. Scoped to instanceId's own config rows rather than checking
// preferred_token_id globally, since a feature can only ever pin a token
// belonging to its own instance.
export function getProtectedTokenIdsForInstance(instanceId: string): Set<string> {
  return new Set(tokenKeepersForInstance(instanceId).keys())
}

// The same, with the labels of the features keeping each token.
export function tokenKeepersForInstance(instanceId: string): Map<string, string[]> {
  const keepers = new Map<string, string[]>()
  const keep = (tokenId: string, label: string) => {
    const labels = keepers.get(tokenId) ?? []
    if (!labels.includes(label)) labels.push(label)
    keepers.set(tokenId, labels)
  }
  for (const feature of PINNABLE_FEATURES) {
    if (feature.keepsToken && !feature.keepsToken(instanceId)) continue
    const row = db.prepare(`SELECT preferred_token_id FROM ${feature.table} WHERE instance_id = ?`)
      .get(instanceId) as { preferred_token_id: string | null } | undefined
    const preferredId = row?.preferred_token_id ?? null
    if (preferredId) keep(preferredId, feature.label)
    if (feature.fallsBackToLatest !== false && feature.isActive(instanceId)) {
      const resolved = resolvePreferredOrLatestTokenId(instanceId, preferredId)
      if (resolved) keep(resolved, feature.label)
    }
  }
  return keepers
}

// True when deleting this token would break a live feature (auth.ts's
// non-ephemeral logout path — a single check, unlike the SSE fan-out that
// getProtectedTokenIdsForInstance's caller optimizes for).
export function isTokenInUseByAnyFeature(instanceId: string, tokenId: string): boolean {
  return getProtectedTokenIdsForInstance(instanceId).has(tokenId)
}

// Whether someone is signed in with this token now.
export function tokenHasLiveSession(tokenId: string): boolean {
  return db.prepare('SELECT 1 FROM sessions WHERE token_id = ? AND last_used_at > ?')
    .get(tokenId, nowUnix() - SESSION_MAX_AGE_SECONDS) !== undefined
}

export function tokenSignedInOnSeveralBrowsers(tokenId: string): boolean {
  return (db.prepare('SELECT COUNT(DISTINCT browser_id) FROM sessions WHERE token_id = ? AND last_used_at > ?')
    .pluck().get(tokenId, nowUnix() - SESSION_MAX_AGE_SECONDS) as number) > 1
}

// Tokens signed in on more than one browser.
export function tokensSignedInOnSeveralBrowsers(instanceId: string): Set<string> {
  const rows = db.prepare(`
    SELECT s.token_id FROM sessions s JOIN tokens t ON t.id = s.token_id
    WHERE t.instance_id = ? AND s.last_used_at > ?
    GROUP BY s.token_id HAVING COUNT(DISTINCT s.browser_id) > 1
  `).pluck().all(instanceId, nowUnix() - SESSION_MAX_AGE_SECONDS) as string[]
  return new Set(rows)
}

// For a feature letting go of a token: signs it out if nothing else keeps it
// and nobody is signed in with it, as logout would have. True if signed out.
export function signOutTokenIfUnneeded(instanceId: string, tokenId: string, reason?: string): boolean {
  if (isTokenInUseByAnyFeature(instanceId, tokenId) || tokenHasLiveSession(tokenId)) return false
  if (!tokenBelongsToInstance(tokenId, instanceId)) return false
  signOutToken(tokenId, { reason })
  return true
}

// Every sign-out drops the display name and role, even when a feature keeps
// the token (the Privacy Policy says so); staff checks and sign-in refill them.
export function clearTokenProfile(tokenId: string): void {
  db.prepare('UPDATE tokens SET display_name = NULL, role = NULL WHERE id = ?').run(tokenId)
}

// Logout: erases the credential, sessions, pins and profile, but keeps the
// row and username so the next sign-in is the same app user. `forfeitStaffEvidence`
// (an operator's forced sign-out) also drops the last staff confirmation, so
// nothing they hold through it outlasts the sign-out.
export function signOutToken(tokenId: string, { forfeitStaffEvidence = false, reason = 'token signed out' } = {}): void {
  db.transaction(() => {
    clearPreferredTokenReferences(tokenId)
    clearStoredCredential(tokenId, reason)
    clearTokenProfile(tokenId)
    db.prepare(`UPDATE tokens SET is_instance_admin = NULL${forfeitStaffEvidence ? ', staff_verified_at = NULL' : ''} WHERE id = ?`).run(tokenId)
  })()
}

// Takes one linked instance off a user's account: the token and its
// sessions, the user's role if it was their last token, and the instance's
// OAuth registration if nobody else is signed in to it.
export function disconnectToken(tokenId: string, reason = 'instance disconnected'): void {
  const ended = db.transaction(() => {
    const target = db.prepare('SELECT app_user_id, instance_id FROM tokens WHERE id = ?').get(tokenId) as
      { app_user_id: string | null; instance_id: string } | undefined
    if (!target) return 0
    clearPreferredTokenReferences(tokenId)
    const { changes } = db.prepare('DELETE FROM sessions WHERE token_id = ?').run(tokenId)
    db.prepare('DELETE FROM tokens WHERE id = ?').run(tokenId)
    // Signed-out rows count here: they keep the role for the next sign-in.
    if (target.app_user_id) {
      const remaining = (db.prepare('SELECT COUNT(*) as cnt FROM tokens WHERE app_user_id = ?').get(target.app_user_id) as { cnt: number }).cnt
      if (remaining === 0) db.prepare('DELETE FROM app_user_roles WHERE app_user_id = ?').run(target.app_user_id)
    }
    // ...but not here: an erased token has nothing to revoke, and sign-in re-registers.
    if (countStoredTokensForInstance(target.instance_id) === 0) clearInstanceCredentials(target.instance_id)
    return changes
  })()
  logSessionsEnded(reason, ended, `token ${tokenId}`)
}

// Used by /auth/downgrade only. Mastodon has no "reduce scope in place"
// API, but deleting the row would sever the
// (instance_id, username) -> app_user_id link, making the next
// /auth/login look like a stranger signing up under invite-only
// signup_mode. Clearing scope instead keeps existingRole lookups working
// while still blocking self-heal auto-elevate (which checks scope).
// preferred_token_id is nulled too: a downgraded token can't do write, so
// each feature should fall back to another admin's token.
export function downgradeToken(tokenId: string): void {
  const ended = db.transaction(() => {
    clearPreferredTokenReferences(tokenId)
    const { changes } = db.prepare('DELETE FROM sessions WHERE token_id = ?').run(tokenId)
    db.prepare('UPDATE tokens SET scope = NULL WHERE id = ?').run(tokenId)
    return changes
  })()
  logSessionsEnded('write access given up', ended, `token ${tokenId}`)
}

// Destroys a token's credential and sessions but keeps its row and pins.
// The row is what ties (instance_id, username) to the app user, so the
// same person can sign in again and upsertToken refills it.
export function clearStoredCredential(tokenId: string, reason = 'token erased'): void {
  const ended = db.transaction(() => {
    const { changes } = db.prepare('DELETE FROM sessions WHERE token_id = ?').run(tokenId)
    db.prepare('UPDATE tokens SET access_token = ?, scope = NULL WHERE id = ?').run(ERASED_CREDENTIAL, tokenId)
    return changes
  })()
  logSessionsEnded(reason, ended, `token ${tokenId}`)
}

// "Orphan" = a token whose sessions all expired without explicit logout —
// the leak ephemeral mode surfaces, since no token should outlive its
// session. Matches getSessionById's SESSION_MAX_AGE_SECONDS freshness check.
// A row whose credential was erased (clearStoredCredential) holds no token
// to leak and is kept on purpose, so it is not an orphan.
function orphanTokenIds(instanceId: string, exceptTokenId?: string): string[] {
  const rows = db.prepare(`
    SELECT t.id FROM tokens t
    WHERE t.instance_id = ? AND ${storedTokenSql('t')}
      AND NOT EXISTS (
        SELECT 1 FROM sessions s
        WHERE s.token_id = t.id
          AND s.last_used_at > ?
      )
  `).all(instanceId, nowUnix() - SESSION_MAX_AGE_SECONDS) as { id: string }[]
  return rows.filter(r => r.id !== exceptTokenId).map(r => r.id)
}

export function countOrphanTokensForInstance(instanceId: string): number {
  return orphanTokenIds(instanceId).length
}

// Deletes every orphan token for this instance and any sessions still
// pointing at them. `exceptTokenId` protects the caller's own current
// token from being reaped if a race briefly made it look orphaned.
export function clearOrphanTokensForInstance(instanceId: string, exceptTokenId?: string): number {
  return db.transaction(() => {
    const ids = orphanTokenIds(instanceId, exceptTokenId)
    if (ids.length === 0) return 0
    const placeholders = ids.map(() => '?').join(',')
    db.prepare(`DELETE FROM sessions WHERE token_id IN (${placeholders})`).run(...ids)
    db.prepare(`DELETE FROM tokens WHERE id IN (${placeholders})`).run(...ids)
    return ids.length
  })()
}

// Pinning a token also anoints that user's handle as the scanner's
// expected identity. The handle outlives the token, so /auth/callback can
// recognize the same user next login and auto-elevate if needed.
//
// An explicit unpin here clears the handle (the operator is removing the
// identity), but signOutToken (logout) leaves it in place — the
// user is just churning credentials — so "log out, log back in, scanner
// still bound to me" works without re-pinning.
export function setScannerPreferredToken(instanceId: string, tokenId: string | null): void {
  ensureScannerConfigRow(instanceId)
  const handle = tokenId !== null
    ? (db.prepare('SELECT username FROM tokens WHERE id = ? AND instance_id = ?')
        .get(tokenId, instanceId) as { username: string | null } | undefined)?.username ?? null
    : null
  db.prepare('UPDATE bot_scanner_config SET preferred_token_id = ?, scanner_user_handle = ? WHERE instance_id = ?')
    .run(tokenId, handle, instanceId)
}

export function getScannerPreferredTokenId(instanceId: string): string | null {
  const row = db
    .prepare('SELECT preferred_token_id FROM bot_scanner_config WHERE instance_id = ?')
    .get(instanceId) as { preferred_token_id: string | null } | undefined
  return row?.preferred_token_id ?? null
}
