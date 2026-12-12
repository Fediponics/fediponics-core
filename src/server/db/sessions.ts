import crypto from 'crypto'
import { dbClient } from './client.js'
import { encrypt, decrypt } from '../encryption.js'
import { instanceAppSecretContext, tokenContext } from './encryption-contexts.js'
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

// `browserId` keeps a switch or re-consent in the same browser's group.
export async function createSession(tokenId: string, browserId: string | null = null): Promise<string> {
  const id = crypto.randomUUID()
  await dbClient.run('INSERT INTO sessions (id, token_id, last_used_at, browser_id) VALUES (?, ?, ?, ?)',
    [hashSessionId(id), tokenId, nowUnix(), browserId ?? crypto.randomUUID()])
  return id
}

// Logs each server sign-out; names a token or instance, never a session.
export function logSessionsEnded(reason: string, count: number, subject: string): void {
  if (count > 0) console.log(`[sessions] ${count} ended: ${reason} (${subject})`)
}

export async function getSessionBrowserId(sessionId: string): Promise<string | null> {
  const row = await dbClient.get<{ browser_id: string }>('SELECT browser_id FROM sessions WHERE id = ?', [hashSessionId(sessionId)])
  return row?.browser_id ?? null
}

// The tokens a browser is still signed in with, on every instance.
export async function browserTokenIds(browserId: string): Promise<string[]> {
  const rows = await dbClient.all<{ token_id: string }>('SELECT DISTINCT token_id FROM sessions WHERE browser_id = ?', [browserId])
  return rows.map(r => r.token_id)
}

// Why a session cookie no longer signs anyone in, for the log.
export async function deadSessionReason(sessionId: string): Promise<'gone' | 'expired' | 'blocked' | 'inactive'> {
  const row = await dbClient.get<{ last_used_at: number; blocked: number }>(`
    SELECT s.last_used_at, EXISTS (
      SELECT 1 FROM tokens t JOIN instances i ON i.id = t.instance_id
      JOIN blocked_app_users b ON b.username = t.username AND b.instance_url = i.instance_url
      WHERE t.id = s.token_id
    ) AS blocked
    FROM sessions s WHERE s.id = ?
  `, [hashSessionId(sessionId)])
  if (!row) return 'gone'
  if (row.last_used_at <= nowUnix() - SESSION_MAX_AGE_SECONDS) return 'expired'
  return row.blocked ? 'blocked' : 'inactive'
}

// Which tokens lost sessions, so the caller can settle them.
export interface EndedSessions {
  count: number
  tokenIds: string[]
}

async function endSessions(sql: string, params: unknown[], reason: string, subject: string): Promise<EndedSessions> {
  const rows = await dbClient.all<{ token_id: string }>(`${sql} RETURNING token_id`, params)
  logSessionsEnded(reason, rows.length, subject)
  return { count: rows.length, tokenIds: [...new Set(rows.map(r => r.token_id))] }
}

// Signs out one browser: every session it holds, for any linked instance.
export function endBrowserSessions(browserId: string, reason: string, subject: string): Promise<EndedSessions> {
  return endSessions('DELETE FROM sessions WHERE browser_id = ?', [browserId], reason, subject)
}

export interface SignedInBrowser {
  // A hash of the browser id: enough to sign it out, never to sign in.
  id: string
  current: boolean
  signed_in_at: number
  last_used_at: number
  instances: string[]
}

function ownerFilter(owner: { app_user_id: string | null; token_id: string }): [string, string] {
  return owner.app_user_id != null ? ['t.app_user_id = ?', owner.app_user_id] : ['t.id = ?', owner.token_id]
}

export function publicBrowserId(browserId: string): string {
  return crypto.createHash('sha256').update(`browser:${browserId}`).digest('hex').slice(0, 32)
}

async function ownerBrowserRows(owner: { app_user_id: string | null; token_id: string }) {
  const [where, value] = ownerFilter(owner)
  return dbClient.all<{ id: string; browser_id: string; created_at: number; last_used_at: number; instance_url: string }>(`
    SELECT s.id, s.browser_id, s.created_at, s.last_used_at, i.instance_url
    FROM sessions s
    JOIN tokens t ON s.token_id = t.id
    JOIN instances i ON t.instance_id = i.id
    WHERE ${where} AND s.last_used_at > ?
  `, [value, nowUnix() - SESSION_MAX_AGE_SECONDS])
}

// Where this person is signed in: one entry per browser, this one first.
export async function listSignedInBrowsers(
  owner: { app_user_id: string | null; token_id: string }, currentSessionId: string,
): Promise<SignedInBrowser[]> {
  const currentHash = hashSessionId(currentSessionId)
  const browsers = new Map<string, SignedInBrowser>()
  for (const row of await ownerBrowserRows(owner)) {
    const entry = browsers.get(row.browser_id)
      ?? { id: publicBrowserId(row.browser_id), current: false, signed_in_at: row.created_at, last_used_at: row.last_used_at, instances: [] }
    entry.current ||= row.id === currentHash
    entry.signed_in_at = Math.min(entry.signed_in_at, row.created_at)
    entry.last_used_at = Math.max(entry.last_used_at, row.last_used_at)
    if (!entry.instances.includes(row.instance_url)) entry.instances.push(row.instance_url)
    browsers.set(row.browser_id, entry)
  }
  return [...browsers.values()].sort((a, b) => Number(b.current) - Number(a.current) || b.last_used_at - a.last_used_at)
}

// Signs out another of this person's browsers, by the id listSignedInBrowsers gave.
export async function endOwnedBrowser(
  owner: { app_user_id: string | null; token_id: string }, publicId: string, subject: string,
): Promise<EndedSessions> {
  const key = (await ownerBrowserRows(owner)).map(r => r.browser_id).find(k => publicBrowserId(k) === publicId)
  if (key == null) return { count: 0, tokenIds: [] }
  const [where, value] = ownerFilter(owner)
  return endSessions(`DELETE FROM sessions WHERE browser_id = ? AND token_id IN (SELECT t.id FROM tokens t WHERE ${where})`,
    [key, value], 'signed out from another device', subject)
}

// Every session this person holds, on every browser.
export function endAllOwnedSessions(owner: { app_user_id: string | null; token_id: string }, subject: string): Promise<EndedSessions> {
  const [where, value] = ownerFilter(owner)
  return endSessions(`DELETE FROM sessions WHERE token_id IN (SELECT t.id FROM tokens t WHERE ${where})`,
    [value], 'signed out everywhere', subject)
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

export async function deleteSessionById(sessionId: string, reason: string, subject: string): Promise<void> {
  const result = await dbClient.run('DELETE FROM sessions WHERE id = ?', [hashSessionId(sessionId)])
  logSessionsEnded(reason, result.changes, subject)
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
      access_token: decrypt(row.access_token as string, tokenContext(row.token_id as string)),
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
      client_secret: decrypt(row.client_secret as string, instanceAppSecretContext(row.instance_id as string)),
      oauth_state: row.oauth_state as string | null,
      registered_scope: row.registered_scope as string | null,
      ...previousApp(row, row.instance_id as string),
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
  // Any case, so a returning person always refills their own row (which every
  // tool that chose them points at); the oldest if case variants ever split it.
  const existing = await dbClient.get<{ id: string }>(
    'SELECT id FROM tokens WHERE instance_id = ? AND lower(username) = lower(?) ORDER BY created_at LIMIT 1', [instanceId, username]
  )
  // Sealed to the row's id, so it's chosen before encrypting.
  const id = existing?.id ?? newId()
  const encryptedToken = encrypt(accessToken, tokenContext(id))
  if (existing) {
    await dbClient.run(
      `UPDATE tokens SET username = ?, access_token = ?, token_type = ?, scope = ?, display_name = ?, role = ?, app_user_id = ?,
         is_instance_admin = ?, staff_verified_at = ?, staff_check_failures = 0, staff_check_next_at = NULL WHERE id = ?`,
      [username, encryptedToken, tokenType, scope, displayName, role, appUserId,
        isInstanceAdmin == null ? null : (isInstanceAdmin ? 1 : 0), nowUnix(), existing.id]
    )
    return existing.id
  }
  await dbClient.run(
    `INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, display_name, role, app_user_id,
                         is_instance_admin, staff_verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, instanceId, encryptedToken, tokenType, scope, username, displayName, role, appUserId,
      isInstanceAdmin == null ? null : (isInstanceAdmin ? 1 : 0), nowUnix()]
  )
  return id
}

