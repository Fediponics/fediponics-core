import db, { dbClient } from './client.js'
import { readCredential, storedTokenSql } from './tokens.js'
import { nowUnix } from './time.js'
import { SESSION_MAX_AGE_SECONDS } from './sessions.js'

export interface TokenDueForStaffReverify {
  id: string
  access_token: string
  // Ciphertext as read. A re-sign-in rewrites it (random IV), so writes below
  // only apply if the row still holds this token.
  stored_token: string
  username: string | null
  instance_url: string
  app_user_id: string | null
  instance_id: string
}

// Tokens with a live session, unverified since `verifiedBefore` and not backing
// off; oldest first so a capped batch always progresses.
export async function getTokensDueForStaffReverify(verifiedBefore: number, limit: number): Promise<TokenDueForStaffReverify[]> {
  const now = nowUnix()
  const rows = await dbClient.all<Omit<TokenDueForStaffReverify, 'stored_token'>>(
    `SELECT t.id, t.access_token, t.username, i.instance_url, t.app_user_id, t.instance_id
     FROM tokens t
     JOIN instances i ON i.id = t.instance_id
     WHERE ${storedTokenSql('t')} AND (t.staff_verified_at IS NULL OR t.staff_verified_at < ?)
       AND (t.staff_check_next_at IS NULL OR t.staff_check_next_at <= ?)
       AND EXISTS (SELECT 1 FROM sessions s WHERE s.token_id = t.id AND s.last_used_at > ?)
     ORDER BY COALESCE(t.staff_verified_at, 0) ASC
     LIMIT ?`,
    [verifiedBefore, now, now - SESSION_MAX_AGE_SECONDS, limit]
  )
  // An erased or undecryptable credential can't be checked, and mustn't stop the batch.
  return rows.flatMap(r => {
    const accessToken = readCredential(r.access_token, r.id)
    return accessToken ? [{ ...r, stored_token: r.access_token, access_token: accessToken }] : []
  })
}

// For a check that confirms staff without the role details (checkStaffRole).
export function markStaffConfirmed(tokenId: string, storedToken: string): void {
  db.prepare('UPDATE tokens SET staff_verified_at = ? WHERE id = ? AND access_token = ?').run(nowUnix(), tokenId, storedToken)
}

// Also refreshes role fields, picking up admin/moderator changes.
export async function markTokenStaffVerified(token: TokenDueForStaffReverify, roleName: string | null, isInstanceAdmin: boolean): Promise<void> {
  await dbClient.run(
    `UPDATE tokens SET staff_verified_at = ?, role = ?, is_instance_admin = ?, staff_check_failures = 0, staff_check_next_at = NULL
     WHERE id = ? AND access_token = ?`,
    [nowUnix(), roleName, isInstanceAdmin ? 1 : 0, token.id, token.stored_token]
  )
}

// 5 failures ≈ 31h unconfirmed: the server has been failing for a while.
export const PROLONGED_FAILURE_COUNT = 5

// Whether the scheduled staff checks for this token have failed for a
// prolonged streak. Evidence a request can't fake.
export function staffChecksFailingForLong(tokenId: string): boolean {
  const row = db.prepare('SELECT staff_check_failures FROM tokens WHERE id = ?').get(tokenId) as { staff_check_failures: number } | undefined
  return (row?.staff_check_failures ?? 0) >= PROLONGED_FAILURE_COUNT
}

// How long a confirmed staff role stands in for a check that can't be made.
export const STAFF_EVIDENCE_MAX_AGE_SECONDS = 30 * 86_400

// Whether this token's staff role was confirmed (at sign-in or by a check) recently enough to rely on.
export function hasRecentStaffEvidence(tokenId: string): boolean {
  return !!db.prepare('SELECT 1 FROM tokens WHERE id = ? AND staff_verified_at >= ?')
    .get(tokenId, nowUnix() - STAFF_EVIDENCE_MAX_AGE_SECONDS)
}

// Schedules the next attempt; returns the consecutive-failure count.
export async function recordStaffCheckFailure(token: TokenDueForStaffReverify, backoffSeconds: (failures: number) => number): Promise<number> {
  const row = await dbClient.get<{ staff_check_failures: number }>(
    'SELECT staff_check_failures FROM tokens WHERE id = ? AND access_token = ?', [token.id, token.stored_token]
  )
  if (!row) return 0
  const failures = row.staff_check_failures + 1
  await dbClient.run(
    'UPDATE tokens SET staff_check_failures = ?, staff_check_next_at = ? WHERE id = ? AND access_token = ?',
    [failures, nowUnix() + backoffSeconds(failures), token.id, token.stored_token]
  )
  return failures
}

// Keeps the token: features may pin it, and Mastodon enforces its permissions anyway.
// Returns how many sessions ended (0 if the token changed since it was read).
export async function endSessionsForToken(token: TokenDueForStaffReverify): Promise<number> {
  const result = await dbClient.run(
    'DELETE FROM sessions WHERE token_id = ? AND EXISTS (SELECT 1 FROM tokens WHERE id = ? AND access_token = ?)',
    [token.id, token.id, token.stored_token]
  )
  return result.changes
}
