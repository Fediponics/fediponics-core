// Two authorisation layers:
//   1. Mastodon role — role.permissions from OAuth /verify_credentials;
//      /auth/callback only issues a session for an admin/moderator. Gates
//      *per-instance* features (scanner config, runs, keys, webhook,
//      domain blocks, reports).
//   2. App role — owner/admin/user in `app_user_roles`. Gates
//      *cross-tenant, app-operator* actions (managing app users, signup
//      mode, invites, waitlist, viewing all customers' data).
//
// `requireAppAdminOrOwner` is for layer 2 ONLY — using it on a
// per-instance route locks out admins entitled to that feature.
import type { Request, Response } from 'express'
import db from './db/client.js'
import type { ActiveSession } from './db/index.js'

export function appRoleOf(appUserId: string | null | undefined): string {
  const row = appUserId
    ? (db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(appUserId) as { role: string } | undefined)
    : undefined
  return row?.role ?? 'user'
}

export function getAppRole(session: ActiveSession): string {
  return appRoleOf(session.token.app_user_id)
}

// The one definition of an app operator, for layer 2 checks.
export function isAppAdminOrOwner(appUserId: string | null | undefined): boolean {
  const role = appRoleOf(appUserId)
  return role === 'owner' || role === 'admin'
}

export function requireAppAdminOrOwner(req: Request, res: Response): boolean {
  if (!isAppAdminOrOwner(req.session!.token.app_user_id)) {
    res.status(403).json({ error: 'Only admins and owners can perform this action' })
    return false
  }
  return true
}
