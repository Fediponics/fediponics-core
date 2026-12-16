import db from './client.js'
import { decrypt } from '../encryption.js'
import { tokenContext } from './encryption-contexts.js'
import type { Token } from './sessions.js'
import { SESSION_MAX_AGE_SECONDS, logSessionsEnded } from './sessions.js'
import { clearInstanceCredentials } from './instances.js'
import { nowUnix } from './time.js'
import { ensureScannerConfigRow, isEphemeralInstance } from './scanner-config.js'

export interface TokenSummary {
  id: string
  username: string | null
  display_name: string | null
  created_at: number
  scope: string
}

// An instance's usable tokens (see usableTokenSql), newest first, or just
// `tokenId` if given. Lazy, so a row that can't be decrypted is skipped
// rather than failing the others.
function* usableTokenRows(instanceId: string, tokenId: string | null = null, columns = '*'): Generator<Record<string, unknown> & { accessToken: string }> {
  const rows = db.prepare(`SELECT ${columns} FROM tokens WHERE instance_id = ? AND (? IS NULL OR id = ?) AND ${usableTokenSql()} ORDER BY created_at DESC`)
    .all(instanceId, tokenId, tokenId) as Record<string, unknown>[]
  for (const row of rows) {
    const accessToken = readCredential(row.access_token as string, row.id as string)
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

// SQL: a feature may run as this token. Not erased, and not downgraded
// (scope NULL: /auth/downgrade revoked it at Mastodon). The one rule every
// feature chooses, offers and protects tokens by; it must also decrypt.
export const usableTokenSql = (alias: TokenAlias = 'tokens') => `${storedTokenSql(alias)} AND ${assertTokenAlias(alias)}.scope IS NOT NULL`

// Tokens on an instance that can still be revoked; signed-out rows don't count.
export function countStoredTokensForInstance(instanceId: string): number {
  return db.prepare(`SELECT COUNT(*) FROM tokens WHERE instance_id = ? AND ${storedTokenSql()}`).pluck().get(instanceId) as number
}

// '' = erased by clearStoredCredential; null = can't be decrypted, or was
// copied in from another token's row.
export function readCredential(stored: string, tokenId: string): string | null {
  try { return decrypt(stored, tokenContext(tokenId)) } catch { return null }
}

// Mastodon hands back an existing token for the same app, user and scopes,
// so a token from a refused sign-in may be one already stored here.
export function isStoredToken(instanceId: string, accessToken: string): boolean {
  for (const row of usableTokenRows(instanceId, null, 'id, access_token')) {
    if (row.accessToken === accessToken) return true
  }
  return false
}

// Whether a feature may be pointed at this token.
export function isUsableToken(instanceId: string, tokenId: string): boolean {
  return !usableTokenRows(instanceId, tokenId, 'id, access_token').next().done
}

// A feature's chosen token, if it can still be used. Never another token:
// whose token it is decides who the feature acts as.
export function resolvePinnedToken(instanceId: string, tokenId: string | null): Token | null {
  if (!tokenId) return null
  const row = usableTokenRows(instanceId, tokenId).next().value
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

// The bot scanner's chosen token, if it can still be used.
export function getScannerToken(instanceId: string): Token | null {
  return resolvePinnedToken(instanceId, getScannerPreferredTokenId(instanceId))
}

// Where a feature's chosen account stands. signed_out resumes at that person's
// next sign-in; unusable (stored but won't decrypt) needs them to sign out and in again.
export type ChosenState = 'none' | 'ok' | 'signed_out' | 'unusable'
export function chosenState(chosenId: string | null, usable: boolean): ChosenState {
  if (!chosenId) return 'none'
  if (usable) return 'ok'
  return tokenStored(chosenId) ? 'unusable' : 'signed_out'
}

// What to tell someone when a feature can't run as its chosen account.
export function chosenAccountProblem(feature: string, state: ChosenState, username: string | null): string | null {
  const who = `@${username ?? 'its account'}`
  if (state === 'signed_out') return `${feature}'s account ${who} is signed out. It resumes when they sign in to Fediponics again, or you choose another account.`
  if (state === 'unusable') return `${feature}'s account ${who} has a token that can't be used. They need to sign in to Fediponics again, or you choose another account.`
  return null
}

// Who a chosen token belongs to, even while they're signed out.
export function tokenUsername(instanceId: string, tokenId: string | null): string | null {
  if (!tokenId) return null
  return (db.prepare('SELECT username FROM tokens WHERE id = ? AND instance_id = ?').pluck().get(tokenId, instanceId) as string | null | undefined) ?? null
}

// The accounts a feature can be pinned to: usable tokens only, newest first.
export function getTokensForInstance(instanceId: string): TokenSummary[] {
  return [...usableTokenRows(instanceId)].map(row => ({
    id: row.id as string,
    username: row.username as string | null,
    display_name: row.display_name as string | null,
    created_at: row.created_at as number,
    scope: row.scope as string,
  }))
}

// Features that run as a chosen token, held in a `preferred_token_id`
// column. One list drives clearPreferredTokenReferences and
// tokenKeepersForInstance, so a new feature needs only one entry here.
export interface PinnableFeature {
  table: string
  // Names the feature where sign-out explains why a token is kept.
  label: string
  // False when the feature's own setting lets sign-out delete its token.
  keepsToken?(instanceId: string): boolean
}

const PINNABLE_FEATURES: PinnableFeature[] = [
  { table: 'bot_scanner_config', label: 'Bot scanner' },
  { table: 'onboarding_config', label: 'Onboarding' },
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

// Only for deleting the token's row: a pin is to the person, so it outlives
// sign-out and resumes when they sign in again and the row is refilled.
export function clearPreferredTokenReferences(tokenId: string): void {
  for (const { table } of PINNABLE_FEATURES) {
    db.prepare(`UPDATE ${table} SET preferred_token_id = NULL WHERE preferred_token_id = ?`).run(tokenId)
  }
}

// Labels of the features that chose this token, whatever their storage
// setting: unlike tokenKeepersForInstance, which asks what sign-out keeps.
export function featuresChoosing(instanceId: string, tokenId: string): string[] {
  return PINNABLE_FEATURES
    .filter(({ table }) => db.prepare(`SELECT 1 FROM ${table} WHERE instance_id = ? AND preferred_token_id = ?`).get(instanceId, tokenId) !== undefined)
    .map(({ label }) => label)
}

// Every token id a feature has chosen on this instance, even while that
// feature is switched off, so sign-out keeps it.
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
  // In Ephemeral mode nothing runs unattended, so no tool keeps a token: a
  // chosen one nobody is signed in with is a leak, and cleared as one. The
  // choice itself stays, so the tool resumes at that person's next sign-in.
  if (isEphemeralInstance(instanceId)) return keepers
  for (const feature of PINNABLE_FEATURES) {
    if (feature.keepsToken && !feature.keepsToken(instanceId)) continue
    const row = db.prepare(`SELECT preferred_token_id FROM ${feature.table} WHERE instance_id = ?`)
      .get(instanceId) as { preferred_token_id: string | null } | undefined
    if (row?.preferred_token_id) keep(row.preferred_token_id, feature.label)
  }
  return keepers
}

// After a feature stops using `previous` (for `next`, or for none): signs
// `previous` out if nothing else keeps it and nobody is signed in with it.
export function releaseReplacedToken(instanceId: string, previous: string | null, next: string | null): boolean {
  return previous !== null && previous !== next && signOutTokenIfUnneeded(instanceId, previous)
}

// Whether the feature in `table` choosing another account (or none) would sign
// `tokenId` out now, so its picker can warn first.
export function releasedOnSwitch(instanceId: string, tokenId: string | null, table: string): boolean {
  if (tokenId === null || tokenHasLiveSession(tokenId)) return false
  const label = PINNABLE_FEATURES.find((f) => f.table === table)?.label
  return (tokenKeepersForInstance(instanceId).get(tokenId) ?? []).every((l) => l === label)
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
// False for one already signed out: a pin can outlive sign-out, so a feature
// may let go of a token that holds nothing.
export function signOutTokenIfUnneeded(instanceId: string, tokenId: string, reason?: string): boolean {
  if (isTokenInUseByAnyFeature(instanceId, tokenId) || tokenHasLiveSession(tokenId)) return false
  if (!tokenBelongsToInstance(tokenId, instanceId) || !tokenStored(tokenId)) return false
  signOutToken(tokenId, { reason })
  return true
}

// The row still holds a credential (it isn't signed out).
export function tokenStored(tokenId: string): boolean {
  return db.prepare(`SELECT 1 FROM tokens WHERE id = ? AND ${storedTokenSql()}`).get(tokenId) !== undefined
}

// Every sign-out drops the display name and role, even when a feature keeps
// the token (the Privacy Policy says so); staff checks and sign-in refill them.
export function clearTokenProfile(tokenId: string): void {
  db.prepare('UPDATE tokens SET display_name = NULL, role = NULL WHERE id = ?').run(tokenId)
}

// Logout: erases the credential, sessions and profile, but keeps the row,
// username and pins, so the next sign-in is the same app user and every tool
// that chose them resumes. `forfeitStaffEvidence`
// (an operator's forced sign-out) also drops the last staff confirmation, so
// nothing they hold through it outlasts the sign-out.
export function signOutToken(tokenId: string, { forfeitStaffEvidence = false, reason = 'token signed out' } = {}): void {
  db.transaction(() => {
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
// Tools that chose them let go: they gave up the access those tools need,
// so no tool resumes as them, or asks them to re-grant it, at their next sign-in.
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
  // A token a tool chose and keeps isn't leaked: it's why it's stored.
  const kept = getProtectedTokenIdsForInstance(instanceId)
  return rows.filter(r => r.id !== exceptTokenId && !kept.has(r.id)).map(r => r.id)
}

export function countOrphanTokensForInstance(instanceId: string): number {
  return orphanTokenIds(instanceId).length
}

// Signs out every orphan token for this instance, as logout would have,
// keeping the rows so pins and the link to the app user survive.
// `exceptTokenId` protects the caller's own current token from being
// reaped if a race briefly made it look orphaned.
export function clearOrphanTokensForInstance(instanceId: string, exceptTokenId?: string): number {
  return db.transaction(() => {
    const ids = orphanTokenIds(instanceId, exceptTokenId)
    for (const id of ids) signOutToken(id, { reason: 'orphan token cleared' })
    return ids.length
  })()
}

// Returns the token it replaced, for releaseReplacedToken.
export function setScannerPreferredToken(instanceId: string, tokenId: string | null): string | null {
  ensureScannerConfigRow(instanceId)
  const previous = getScannerPreferredTokenId(instanceId)
  db.prepare('UPDATE bot_scanner_config SET preferred_token_id = ? WHERE instance_id = ?').run(tokenId, instanceId)
  return previous
}

export function getScannerPreferredTokenId(instanceId: string): string | null {
  const row = db
    .prepare('SELECT preferred_token_id FROM bot_scanner_config WHERE instance_id = ?')
    .get(instanceId) as { preferred_token_id: string | null } | undefined
  return row?.preferred_token_id ?? null
}
