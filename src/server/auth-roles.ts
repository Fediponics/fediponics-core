// Two distinct authorisation layers exist in this app:
//
//   1. Mastodon role  — the `role.permissions` bitfield from the Mastodon
//      OAuth /verify_credentials response. The /auth/callback flow only
//      issues a session if the user is a Mastodon admin or moderator on
//      their instance. Any authenticated session therefore implies "Mastodon
//      admin/moderator on this session's instance", and that is the right
//      gate for *per-instance* features (scanner config, runs, IPQS key,
//      webhook, domain blocks, reports, etc. — the actual product surface
//      our customers use).
//
//   2. App role      — owner / admin / user, stored in `app_user_roles`.
//      This governs *cross-tenant, app-operator* actions: managing other
//      app users, blocking app users, signup mode, invite tokens, the
//      waitlist, IPQS cache settings, viewing instances/feedback across
//      all customers, scanner test-account labels, etc.
//
// `requireAppAdminOrOwner` is for layer 2 ONLY. Don't reach for it on a
// route that just operates on the caller's own Mastodon instance — that
// would lock Mastodon admins out of features they're entitled to.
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
