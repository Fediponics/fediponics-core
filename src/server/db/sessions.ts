import crypto from 'crypto'
import { dbClient } from './client.js'
import { encrypt, decrypt } from '../encryption.js'
import { newId } from './ids.js'
import { nowUnix } from './time.js'
import { previousApp, type Instance } from './instances.js'

export interface Token {
  id: string
  instance_id: string
  access_token: string
  token_type: string
  scope: string
  username: string | null
  display_name: string | null
  color: string | null
  app_user_id: string | null
  // 1 when the account held Mastodon's Administrator permission at login,
  // 0 when it did not, NULL for a session predating the column. NULL means
  // unknown — never treat it as "not an administrator". See migration 007.
  is_instance_admin: number | null
}

export interface ActiveSession {
  token: Token
  instance: Instance
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      session?: ActiveSession
    }
  }
}

export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60 // 30 days

// sessions.id holds a SHA-256 of the cookie value, never the value itself,
// so a leaked database or backup can't be replayed as live sessions (access
// tokens are encrypted at rest for the same reason). The cookie value is a
// random UUID, so an unsalted hash is enough. Every lookup or delete by
// cookie value must go through this.
export function hashSessionId(sessionId: string): string {
  return crypto.createHash('sha256').update(sessionId).digest('hex')
}

export async function createSession(tokenId: string): Promise<string> {
  const id = crypto.randomUUID()
  await dbClient.run('INSERT INTO sessions (id, token_id, last_used_at) VALUES (?, ?, ?)', [hashSessionId(id), tokenId, nowUnix()])
  return id
}

// Blocking deletes sessions but keeps tokens, so anything that mints a
// session from a stored token must check this too.
export async function isAppUserBlocked(username: string | null, instanceUrl: string): Promise<boolean> {
  if (username == null) return false
  const row = await dbClient.get(
    'SELECT 1 FROM blocked_app_users WHERE username = ? AND instance_url = ?', [username, instanceUrl]
  )
  return row !== undefined
}

export async function deleteSessionById(sessionId: string): Promise<void> {
  await dbClient.run('DELETE FROM sessions WHERE id = ?', [hashSessionId(sessionId)])
}

// Expired sessions can't be used, but nothing else deletes them. Each token
// keeps its most recent one: the admin user list and "last seen" read them.
export async function pruneExpiredSessions(): Promise<void> {
  await dbClient.run(`
    DELETE FROM sessions
    WHERE last_used_at <= ?
      AND EXISTS (
        SELECT 1 FROM sessions newer
        WHERE newer.token_id = sessions.token_id
          AND (newer.last_used_at > sessions.last_used_at
            OR (newer.last_used_at = sessions.last_used_at AND newer.id > sessions.id))
      )
  `, [nowUnix() - SESSION_MAX_AGE_SECONDS])
}

// Read-only: unlike getSessionById, polling this doesn't keep a session alive.
export async function isSessionLive(sessionId: string): Promise<boolean> {
  const row = await dbClient.get(
    'SELECT 1 FROM sessions WHERE id = ? AND last_used_at > ?',
    [hashSessionId(sessionId), nowUnix() - SESSION_MAX_AGE_SECONDS]
  )
  return row !== undefined
}

export async function getSessionById(sessionId: string): Promise<ActiveSession | null> {
  const now = nowUnix()
  const storedId = hashSessionId(sessionId)
  const row = await dbClient.get<Record<string, unknown>>(
    `SELECT t.id as token_id, t.instance_id, t.access_token, t.token_type, t.scope, t.username, t.display_name, t.color, t.app_user_id, t.is_instance_admin,
            i.instance_url, i.client_id, i.client_secret, i.oauth_state, i.registered_scope,
            i.prev_client_id, i.prev_client_secret
     FROM sessions s
     JOIN tokens t ON s.token_id = t.id
     JOIN instances i ON t.instance_id = i.id
     WHERE s.id = ? AND s.last_used_at > ?
       AND NOT EXISTS (SELECT 1 FROM blocked_app_users b WHERE b.username = t.username AND b.instance_url = i.instance_url)`,
    [storedId, now - SESSION_MAX_AGE_SECONDS]
  )

  if (!row) return null

  await dbClient.run('UPDATE sessions SET last_used_at = ? WHERE id = ? AND last_used_at < ?', [now, storedId, now - 3600])

  return {
    token: {
      id: row.token_id as string,
      instance_id: row.instance_id as string,
      access_token: decrypt(row.access_token as string),
      token_type: row.token_type as string,
      scope: row.scope as string,
      username: row.username as string | null,
      display_name: row.display_name as string | null,
      color: row.color as string | null,
      app_user_id: row.app_user_id as string | null,
      is_instance_admin: row.is_instance_admin as number | null,
    },
    instance: {
      id: row.instance_id as string,
      instance_url: row.instance_url as string,
      client_id: row.client_id as string,
      client_secret: decrypt(row.client_secret as string),
      oauth_state: row.oauth_state as string | null,
      registered_scope: row.registered_scope as string | null,
      ...previousApp(row),
    },
  }
}

export async function createAppUser(): Promise<string> {
  const id = newId()
  await dbClient.run('INSERT INTO app_users (id) VALUES (?)', [id])
  return id
}

export async function setTokenColor(tokenId: string, appUserId: string, color: string | null): Promise<boolean> {
  const result = await dbClient.run(
    'UPDATE tokens SET color = ? WHERE id = ? AND app_user_id = ?', [color, tokenId, appUserId]
  )
  return result.changes > 0
}

export async function upsertToken(
  instanceId: string,
  username: string,
  accessToken: string,
  tokenType: string,
  scope: string,
  displayName: string | null,
  role: string | null,
  appUserId: string,
  isInstanceAdmin: boolean | null = null
): Promise<string> {
  const encryptedToken = encrypt(accessToken)
  const existing = await dbClient.get<{ id: string }>(
    'SELECT id FROM tokens WHERE instance_id = ? AND username = ?', [instanceId, username]
  )
  if (existing) {
    await dbClient.run(
      `UPDATE tokens SET access_token = ?, token_type = ?, scope = ?, display_name = ?, role = ?, app_user_id = ?,
         is_instance_admin = ?, staff_verified_at = ?, staff_check_failures = 0, staff_check_next_at = NULL WHERE id = ?`,
      [encryptedToken, tokenType, scope, displayName, role, appUserId, isInstanceAdmin == null ? null : (isInstanceAdmin ? 1 : 0), nowUnix(), existing.id]
    )
    return existing.id
  }
  const id = newId()
  await dbClient.run(
    `INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, display_name, role, app_user_id,
                         is_instance_admin, staff_verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, instanceId, encryptedToken, tokenType, scope, username, displayName, role, appUserId,
      isInstanceAdmin == null ? null : (isInstanceAdmin ? 1 : 0), nowUnix()]
  )
  return id
}

