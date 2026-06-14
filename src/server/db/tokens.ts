import db from './client.js'
import { decrypt } from '../encryption.js'
import type { Token } from './sessions.js'
import { SESSION_MAX_AGE_SECONDS } from './sessions.js'

export interface TokenSummary {
  id: number
  username: string | null
  display_name: string | null
  created_at: number
  scope: string
}

// Returns the bot scanner's effective token for an instance: the explicitly-set
// preferred token if it still exists, otherwise the most recent token. Falls
// back to the latest token if the preferred id has been deleted.
export function getLatestTokenForInstance(instanceId: number): Token | null {
  const config = db
    .prepare('SELECT preferred_token_id FROM bot_scanner_config WHERE instance_id = ?')
    .get(instanceId) as { preferred_token_id: number | null } | undefined
  const preferredId = config?.preferred_token_id ?? null

  const row = preferredId
    ? db.prepare('SELECT * FROM tokens WHERE id = ? AND instance_id = ?').get(preferredId, instanceId) as Record<string, unknown> | undefined
      ?? db.prepare('SELECT * FROM tokens WHERE instance_id = ? ORDER BY created_at DESC LIMIT 1').get(instanceId) as Record<string, unknown> | undefined
    : db.prepare('SELECT * FROM tokens WHERE instance_id = ? ORDER BY created_at DESC LIMIT 1').get(instanceId) as Record<string, unknown> | undefined
  if (!row) return null
  return {
    id: row.id as number,
    instance_id: row.instance_id as number,
    access_token: decrypt(row.access_token as string),
    token_type: row.token_type as string,
    scope: row.scope as string,
    username: row.username as string | null,
    app_user_id: row.app_user_id as number | null,
  }
}

export function getTokensForInstance(instanceId: number): TokenSummary[] {
  return db
    .prepare('SELECT id, username, display_name, created_at, scope FROM tokens WHERE instance_id = ? ORDER BY created_at DESC')
    .all(instanceId) as TokenSummary[]
}

// Atomically remove a token and any sessions referencing it. Used by the
// ephemeral-mode logout path and by /auth/downgrade so a "log out" leaves
// no usable credential behind on this instance.
//
// Clears bot_scanner_config.preferred_token_id if it references this token
// — otherwise the FK constraint (preferred_token_id → tokens(id)) blocks
// the delete when a user has self-pinned as the scanner's preferred token.
// scanner_user_handle is intentionally preserved: it's the persistent intent
// signal that /auth/callback uses to auto-elevate the same user on re-login,
// even after their token row has been deleted.
export function deleteToken(tokenId: number): void {
  db.transaction(() => {
    db.prepare('UPDATE bot_scanner_config SET preferred_token_id = NULL WHERE preferred_token_id = ?').run(tokenId)
    db.prepare('DELETE FROM sessions WHERE token_id = ?').run(tokenId)
    db.prepare('DELETE FROM tokens WHERE id = ?').run(tokenId)
  })()
}

// "Orphan" = a token whose owning session(s) all expired without an explicit
// logout. In ephemeral mode this is the leak we surface to the user, since
// the whole point is that no token should outlive its session.
//
// A token is an orphan when no session row pointing at it is still within
// the SESSION_MAX_AGE_SECONDS window. We match getSessionById's freshness
// check exactly so what we count here matches what the auth layer treats
// as a usable session.
export function countOrphanTokensForInstance(instanceId: number): number {
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM tokens t
    WHERE t.instance_id = ?
      AND NOT EXISTS (
        SELECT 1 FROM sessions s
        WHERE s.token_id = t.id
          AND s.last_used_at > unixepoch() - ?
      )
  `).get(instanceId, SESSION_MAX_AGE_SECONDS) as { n: number }
  return row.n
}

// Deletes every orphan token for this instance (and any sessions still
// pointing at them, even expired ones — saves the lazy DB sweep later).
// `exceptTokenId` is for the session-bound clear endpoint: we never want the
// caller's current token to be reaped out from under them, even if some race
// or clock skew made it briefly look orphaned.
export function clearOrphanTokensForInstance(instanceId: number, exceptTokenId?: number): number {
  return db.transaction(() => {
    const exclusion = exceptTokenId != null ? ' AND t.id != ?' : ''
    const params: unknown[] = exceptTokenId != null
      ? [instanceId, SESSION_MAX_AGE_SECONDS, exceptTokenId]
      : [instanceId, SESSION_MAX_AGE_SECONDS]
    const rows = db.prepare(`
      SELECT t.id FROM tokens t
      WHERE t.instance_id = ?
        AND NOT EXISTS (
          SELECT 1 FROM sessions s
          WHERE s.token_id = t.id
            AND s.last_used_at > unixepoch() - ?
        )${exclusion}
    `).all(...params) as Array<{ id: number }>
    if (rows.length === 0) return 0
    const ids = rows.map(r => r.id)
    const placeholders = ids.map(() => '?').join(',')
    db.prepare(`DELETE FROM sessions WHERE token_id IN (${placeholders})`).run(...ids)
    db.prepare(`DELETE FROM tokens WHERE id IN (${placeholders})`).run(...ids)
    return ids.length
  })()
}

// Pinning a token also anoints that user's handle as the scanner's expected
// identity. The handle outlives the token (it survives /auth/downgrade
// deleting the row), so /auth/callback can recognize the same user on next
// login and auto-elevate if the scanner needs write scope.
//
// Asymmetry with deleteToken: an EXPLICIT unpin here clears the handle
// because the operator is deliberately removing the scanner's identity.
// In contrast, deleteToken (called by ephemeral logout / downgrade) leaves
// the handle in place — the user is just churning credentials, not opting
// out of being the scanner. That's what makes "log out, log back in,
// scanner is still bound to me" possible without re-pinning.
export function setScannerPreferredToken(instanceId: number, tokenId: number | null): void {
  db.prepare('INSERT OR IGNORE INTO bot_scanner_config (instance_id) VALUES (?)').run(instanceId)
  const handle = tokenId !== null
    ? (db.prepare('SELECT username FROM tokens WHERE id = ? AND instance_id = ?')
        .get(tokenId, instanceId) as { username: string | null } | undefined)?.username ?? null
    : null
  db.prepare('UPDATE bot_scanner_config SET preferred_token_id = ?, scanner_user_handle = ? WHERE instance_id = ?')
    .run(tokenId, handle, instanceId)
}

export function getScannerPreferredTokenId(instanceId: number): number | null {
  const row = db
    .prepare('SELECT preferred_token_id FROM bot_scanner_config WHERE instance_id = ?')
    .get(instanceId) as { preferred_token_id: number | null } | undefined
  return row?.preferred_token_id ?? null
}
