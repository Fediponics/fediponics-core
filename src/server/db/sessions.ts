import crypto from 'crypto'
import db from './client.js'
import { encrypt, decrypt } from '../encryption.js'
import type { Instance } from './instances.js'

export interface Token {
  id: number
  instance_id: number
  access_token: string
  token_type: string
  scope: string
  username: string | null
  app_user_id: number | null
}

export interface LinkedInstance {
  token_id: number
  instance_url: string
  username: string | null
  display_name: string | null
  color: string | null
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

export function createSession(tokenId: number): string {
  const id = crypto.randomUUID()
  db.prepare('INSERT INTO sessions (id, token_id, last_used_at) VALUES (?, ?, unixepoch())').run(id, tokenId)
  return id
}

export function getSessionById(sessionId: string): ActiveSession | null {
  const row = db
    .prepare(
      `SELECT t.id as token_id, t.instance_id, t.access_token, t.token_type, t.scope, t.username, t.app_user_id,
              i.instance_url, i.client_id, i.client_secret, i.oauth_state, i.registered_scope
       FROM sessions s
       JOIN tokens t ON s.token_id = t.id
       JOIN instances i ON t.instance_id = i.id
       WHERE s.id = ? AND s.last_used_at > unixepoch() - ?`
    )
    .get(sessionId, SESSION_MAX_AGE_SECONDS) as Record<string, unknown> | undefined

  if (!row) return null

  db.prepare('UPDATE sessions SET last_used_at = unixepoch() WHERE id = ? AND last_used_at < unixepoch() - 3600').run(sessionId)

  return {
    token: {
      id: row.token_id as number,
      instance_id: row.instance_id as number,
      access_token: decrypt(row.access_token as string),
      token_type: row.token_type as string,
      scope: row.scope as string,
      username: row.username as string | null,
      app_user_id: row.app_user_id as number | null,
    },
    instance: {
      id: row.instance_id as number,
      instance_url: row.instance_url as string,
      client_id: row.client_id as string,
      client_secret: decrypt(row.client_secret as string),
      oauth_state: row.oauth_state as string | null,
      registered_scope: row.registered_scope as string | null,
    },
  }
}

export function createAppUser(): number {
  const result = db.prepare('INSERT INTO app_users DEFAULT VALUES').run()
  return result.lastInsertRowid as number
}

export function getLinkedInstances(appUserId: number): LinkedInstance[] {
  return db.prepare(
    `SELECT t.id as token_id, i.instance_url, t.username, t.display_name, t.color
     FROM tokens t
     JOIN instances i ON t.instance_id = i.id
     WHERE t.app_user_id = ?
     ORDER BY i.instance_url`
  ).all(appUserId) as LinkedInstance[]
}

export function setTokenColor(tokenId: number, appUserId: number, color: string | null): boolean {
  const result = db.prepare(
    'UPDATE tokens SET color = ? WHERE id = ? AND app_user_id = ?'
  ).run(color, tokenId, appUserId)
  return result.changes > 0
}

export function upsertToken(
  instanceId: number,
  username: string,
  accessToken: string,
  tokenType: string,
  scope: string,
  displayName: string | null,
  role: string | null,
  appUserId: number
): number {
  const encryptedToken = encrypt(accessToken)
  const existing = db
    .prepare('SELECT id FROM tokens WHERE instance_id = ? AND username = ?')
    .get(instanceId, username) as { id: number } | undefined
  if (existing) {
    db.prepare(
      'UPDATE tokens SET access_token = ?, token_type = ?, scope = ?, display_name = ?, role = ?, app_user_id = ? WHERE id = ?'
    ).run(encryptedToken, tokenType, scope, displayName, role, appUserId, existing.id)
    return existing.id
  }
  const result = db.prepare(
    'INSERT INTO tokens (instance_id, access_token, token_type, scope, username, display_name, role, app_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(instanceId, encryptedToken, tokenType, scope, username, displayName, role, appUserId)
  return result.lastInsertRowid as number
}

