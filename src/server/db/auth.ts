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
export const OAUTH_STATE_TTL_SECONDS = 600

// `linkAppUserId` is set only by POST /auth/link: the callback attaches the
// new token to that app user, and only if the same app user still holds the
// browser's session when it lands. Every other flow is a plain sign-in.
export function createPendingOauthState(
  instanceId: string,
  requestedScope: string,
  returnTo: string | null = null,
  linkAppUserId: string | null = null,
): string {
  const state = crypto.randomBytes(16).toString('hex')
  db.prepare(
    'INSERT INTO pending_oauth_states (oauth_state, instance_id, requested_scope, return_to, link_app_user_id) VALUES (?, ?, ?, ?, ?)'
  ).run(state, instanceId, requestedScope, returnTo, linkAppUserId)
  return state
}

export interface PendingOauthState {
  instance_id: string
  requested_scope: string | null
  return_to: string | null
  link_app_user_id: string | null
}

export function consumePendingOauthState(state: string): PendingOauthState | null {
  const row = db
    .prepare('SELECT instance_id, requested_scope, return_to, link_app_user_id FROM pending_oauth_states WHERE oauth_state = ? AND created_at > ?')
    .get(state, nowUnix() - OAUTH_STATE_TTL_SECONDS) as PendingOauthState | undefined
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

// True when `appUserId` is the earliest identity this app has ever had —
// the only one that may become owner automatically or via claim-owner.
// app_users rows are never deleted, so the answer never moves to anyone
// else: an owner row going missing later (its holder disconnecting their
// last instance drops it) never hands ownership to whoever signs in next.
//
// "Earliest", not "only": two first-ever sign-ins racing on a fresh install
// both create their row before either checks, and a "sole user" rule would
// then refuse both and leave the app with no owner at all. Every caller
// agrees on the same earliest row, so exactly one of them wins. rowid breaks
// ties within created_at's one-second resolution by insertion order.
//
// Legacy tokens predating app_users (NULL app_user_id) mean someone used
// the app before any row here existed, so nobody is "first" by this rule.
export function isFirstAppUser(appUserId: string): boolean {
  const legacy = db.prepare('SELECT 1 FROM tokens WHERE app_user_id IS NULL LIMIT 1').get()
  if (legacy) return false
  const first = db.prepare('SELECT id FROM app_users ORDER BY created_at, rowid LIMIT 1').get() as { id: string } | undefined
  return first?.id === appUserId
}
