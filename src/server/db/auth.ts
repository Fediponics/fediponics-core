import crypto from 'crypto'
import db from './client.js'
import { getAppSetting, setAppSetting } from './app-settings.js'
import { getInstanceSetting, setInstanceSetting } from './instances.js'

export type SignupMode = 'open' | 'closed' | 'invite_only'

export function instanceHasUsers(instanceUrl: string): boolean {
  const row = db.prepare(`
    SELECT 1 FROM tokens t
    JOIN instances i ON t.instance_id = i.id
    JOIN app_user_roles ar ON ar.app_user_id = t.app_user_id
    WHERE i.instance_url = ? LIMIT 1
  `).get(instanceUrl)
  return row !== undefined
}

export function anyUsersExist(): boolean {
  const row = db.prepare('SELECT 1 FROM app_user_roles LIMIT 1').get()
  return row !== undefined
}

export function getSignupMode(instanceUrl: string): SignupMode {
  const value = getInstanceSetting(instanceUrl, 'signup_mode')
  if (value === 'open' || value === 'closed' || value === 'invite_only') return value
  return 'open'
}

export function setSignupMode(instanceUrl: string, mode: SignupMode): void {
  setInstanceSetting(instanceUrl, 'signup_mode', mode)
}

export function getHomeSignupMode(): SignupMode {
  const value = getAppSetting('signup_mode')
  if (value === 'open' || value === 'closed' || value === 'invite_only') return value
  return 'open'
}

export function setHomeSignupMode(mode: SignupMode): void {
  setAppSetting('signup_mode', mode)
}

export function getInviteTokens(): {
  token: string; created_by: string | null; used_at: number | null
  used_by: string | null; created_at: number; note: string | null
}[] {
  return db
    .prepare('SELECT token, created_by, used_at, used_by, created_at, note FROM invite_tokens ORDER BY created_at DESC')
    .all() as { token: string; created_by: string | null; used_at: number | null; used_by: string | null; created_at: number; note: string | null }[]
}

export function createInviteToken(createdBy: string | null, note?: string | null): string {
  const token = crypto.randomBytes(16).toString('hex')
  db.prepare('INSERT INTO invite_tokens (token, created_by, note) VALUES (?, ?, ?)').run(token, createdBy, note ?? null)
  return token
}

export function deleteInviteToken(token: string): boolean {
  const result = db.prepare('DELETE FROM invite_tokens WHERE token = ?').run(token)
  return result.changes > 0
}

export function consumeInviteToken(token: string, usedBy?: string): boolean {
  const row = db
    .prepare('SELECT token FROM invite_tokens WHERE token = ? AND used_at IS NULL')
    .get(token)
  if (!row) return false
  db.prepare('UPDATE invite_tokens SET used_at = unixepoch(), used_by = ? WHERE token = ?').run(usedBy ?? null, token)
  return true
}

export function addWaitlistEmail(email: string): { duplicate: boolean } {
  const existing = db.prepare('SELECT 1 FROM waitlist_emails WHERE email = ?').get(email)
  if (existing) return { duplicate: true }
  db.prepare('INSERT INTO waitlist_emails (email) VALUES (?)').run(email)
  return { duplicate: false }
}

export function getWaitlistEmails(): { email: string; created_at: number }[] {
  return db
    .prepare('SELECT email, created_at FROM waitlist_emails ORDER BY created_at DESC')
    .all() as { email: string; created_at: number }[]
}

export function deleteWaitlistEmail(email: string): boolean {
  return db.prepare('DELETE FROM waitlist_emails WHERE email = ?').run(email).changes > 0
}

// Pending OAuth states — keyed by state token so concurrent flows for the same
// instance do not overwrite each other.
const OAUTH_STATE_TTL_SECONDS = 600

export function createPendingOauthState(
  instanceId: number,
  requestedScope: string,
  returnTo: string | null = null,
): string {
  const state = crypto.randomBytes(16).toString('hex')
  db.prepare(
    'INSERT INTO pending_oauth_states (oauth_state, instance_id, requested_scope, return_to) VALUES (?, ?, ?, ?)'
  ).run(state, instanceId, requestedScope, returnTo)
  return state
}

export function consumePendingOauthState(state: string): {
  instance_id: number
  requested_scope: string | null
  return_to: string | null
} | null {
  const row = db
    .prepare('SELECT instance_id, requested_scope, return_to FROM pending_oauth_states WHERE oauth_state = ? AND created_at > unixepoch() - ?')
    .get(state, OAUTH_STATE_TTL_SECONDS) as { instance_id: number; requested_scope: string | null; return_to: string | null } | undefined
  if (!row) return null
  db.prepare('DELETE FROM pending_oauth_states WHERE oauth_state = ?').run(state)
  return row
}

export function savePendingInvite(state: string, inviteToken: string): void {
  db.prepare('INSERT OR REPLACE INTO pending_oauth_invites (oauth_state, invite_token) VALUES (?, ?)').run(state, inviteToken)
}

export function consumePendingInvite(state: string): string | null {
  const row = db.prepare('SELECT invite_token FROM pending_oauth_invites WHERE oauth_state = ?').get(state) as { invite_token: string } | undefined
  db.prepare('DELETE FROM pending_oauth_invites WHERE oauth_state = ?').run(state)
  return row?.invite_token ?? null
}

export function sweepPendingOauth(): void {
  db.prepare('DELETE FROM pending_oauth_states WHERE created_at < unixepoch() - ?').run(OAUTH_STATE_TTL_SECONDS)
  db.prepare('DELETE FROM pending_oauth_invites WHERE created_at < unixepoch() - 3600').run()
}
