import crypto from 'crypto'
import db from './client.js'
import { getAppSetting, setAppSetting } from './app-settings.js'
import { getInstanceSetting, setInstanceSetting } from './instances.js'
import { nowUnix } from './time.js'

export type SignupMode = 'open' | 'closed'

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

export function getSignupMode(instanceUrl: string): string {
  return getInstanceSetting(instanceUrl, 'signup_mode') ?? 'open'
}

export function setSignupMode(instanceUrl: string, mode: string): void {
  setInstanceSetting(instanceUrl, 'signup_mode', mode)
}

export function getHomeSignupMode(): string {
  return getAppSetting('signup_mode') ?? 'open'
}

export function setHomeSignupMode(mode: string): void {
  setAppSetting('signup_mode', mode)
}

// Pending OAuth states — keyed by state token so concurrent flows for the same
// instance do not overwrite each other.
const OAUTH_STATE_TTL_SECONDS = 600

export function createPendingOauthState(
  instanceId: string,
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
  instance_id: string
  requested_scope: string | null
  return_to: string | null
} | null {
  const row = db
    .prepare('SELECT instance_id, requested_scope, return_to FROM pending_oauth_states WHERE oauth_state = ? AND created_at > ?')
    .get(state, nowUnix() - OAUTH_STATE_TTL_SECONDS) as { instance_id: string; requested_scope: string | null; return_to: string | null } | undefined
  if (!row) return null
  db.prepare('DELETE FROM pending_oauth_states WHERE oauth_state = ?').run(state)
  return row
}

export function getAppRole(appUserId: string | null): string {
  if (!appUserId) return 'user'
  const row = db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(appUserId) as { role: string } | undefined
  return row?.role ?? 'user'
}

export function sweepPendingOauth(): void {
  db.prepare('DELETE FROM pending_oauth_states WHERE created_at < ?').run(nowUnix() - OAUTH_STATE_TTL_SECONDS)
}
