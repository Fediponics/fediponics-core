import crypto from 'crypto'
import { dbClient } from './client.js'
import { encrypt, decrypt } from '../encryption.js'
import { newId } from './ids.js'
import { nowUnix } from './time.js'
import type { Instance } from './instances.js'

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

export async function createSession(tokenId: string): Promise<string> {
  const id = crypto.randomUUID()
  await dbClient.run('INSERT INTO sessions (id, token_id, last_used_at) VALUES (?, ?, ?)', [id, tokenId, nowUnix()])
  return id
}

export async function getSessionById(sessionId: string): Promise<ActiveSession | null> {
  const now = nowUnix()
  const row = await dbClient.get<Record<string, unknown>>(
    `SELECT t.id as token_id, t.instance_id, t.access_token, t.token_type, t.scope, t.username, t.display_name, t.color, t.app_user_id, t.is_instance_admin,
            i.instance_url, i.client_id, i.client_secret, i.oauth_state, i.registered_scope
     FROM sessions s
     JOIN tokens t ON s.token_id = t.id
     JOIN instances i ON t.instance_id = i.id
     WHERE s.id = ? AND s.last_used_at > ?`,
    [sessionId, now - SESSION_MAX_AGE_SECONDS]
  )

  if (!row) return null

  await dbClient.run('UPDATE sessions SET last_used_at = ? WHERE id = ? AND last_used_at < ?', [now, sessionId, now - 3600])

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
      'UPDATE tokens SET access_token = ?, token_type = ?, scope = ?, display_name = ?, role = ?, app_user_id = ?, is_instance_admin = ? WHERE id = ?',
      [encryptedToken, tokenType, scope, displayName, role, appUserId, isInstanceAdmin == null ? null : (isInstanceAdmin ? 1 : 0), existing.id]
    )
    return existing.id
  }
  const id = newId()
  await dbClient.run(
    'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, display_name, role, app_user_id, is_instance_admin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, instanceId, encryptedToken, tokenType, scope, username, displayName, role, appUserId, isInstanceAdmin == null ? null : (isInstanceAdmin ? 1 : 0)]
  )
  return id
}

