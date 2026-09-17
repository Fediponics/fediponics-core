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

export function getAppRole(session: ActiveSession): string {
  const row = session.token.app_user_id
    ? (db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(session.token.app_user_id) as { role: string } | undefined)
    : undefined
  return row?.role ?? 'user'
}

export function requireAppAdminOrOwner(req: Request, res: Response): boolean {
  const role = getAppRole(req.session!)
  if (role !== 'owner' && role !== 'admin') {
    res.status(403).json({ error: 'Only admins and owners can perform this action' })
    return false
  }
  return true
}
