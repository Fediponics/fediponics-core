import { Router, Request, Response } from 'express'
import db, { isFirstAppUser, hashSessionId, signOutToken, clearPreferredTokenReferences, logSessionsEnded } from '../db/index.js'
import { newId } from '../db/ids.js'
import { getAppRole, requireAppAdminOrOwner } from '../auth-roles.js'
import { getSessionIdFromRequest } from '../session-cookie.js'
import { escapeLikePattern } from '../db/like-utils.js'
import { nowUnix } from '../db/time.js'
import { broadcastState } from '../scanner-state.js'

const router = Router()

// An app admin removing someone: signed out, and no tool resumes as them.
function removeFromTools(tokenId: string, reason: string): void {
  clearPreferredTokenReferences(tokenId)
  signOutToken(tokenId, { forfeitStaffEvidence: true, reason })
}

// Only an owner may act against an owner, so admins can't lock owners out.
// Sends the 403 and returns false when refused.
function mayActOnAppUsers(req: Request, res: Response, targetAppUserIds: (string | null)[]): boolean {
  if (getAppRole(req.session!) === 'owner') return true
  const ids = targetAppUserIds.filter((id): id is string => id != null)
  const targetsOwner = ids.some(id =>
    (db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(id) as { role: string } | undefined)?.role === 'owner')
  if (targetsOwner) {
    res.status(403).json({ error: 'Only an owner can do this to another owner' })
    return false
  }
  return true
}

// Not scoped to the caller's instance: /app/sessions lists every instance's users.
function appUserIdForToken(tokenId: string): string | null {
  const row = db.prepare('SELECT app_user_id FROM tokens WHERE id = ?').get(tokenId) as { app_user_id: string | null } | undefined
  return row?.app_user_id ?? null
}

// --- App sessions (users who have signed into this app) ---
router.get('/app/sessions', (req: Request, res: Response) => {
  if (!requireAppAdminOrOwner(req, res)) return
  const ownSessionId = getSessionIdFromRequest(req)

  const page = Math.max(0, parseInt(String(req.query.page ?? '0'), 10) || 0)
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? '10'), 10) || 10))
  const offset = page * limit
  const q = String(req.query.q ?? '').trim()
  const qLike = `%${escapeLikePattern(q)}%`

  // null app_user_id rows are each their own group; 'token:'+token_id is a
  // sentinel that can't collide with a real app_user_id. A numeric
  // -token_id sentinel worked with integer ids but not UUIDs (unary minus
  // on TEXT coerces via the leading digit, colliding unrelated UUIDs).
  // WHERE sentinel: (? = '') is true when q is empty, skipping the LIKE checks.
  // LOWER() on both sides rather than relying on SQLite's default
  // case-insensitive LIKE — that default doesn't hold on Postgres, whose
  // LIKE is case-sensitive (see DATABASE_PORTABILITY_PLAN.md). LOWER(?)
  // rather than pre-lowering in JS: SQLite's LOWER() is ASCII-only while
  // JS's toLowerCase() is Unicode-aware, so applying the same LOWER() to
  // both sides keeps them consistent (see like-utils.ts).
  const { total_groups } = db.prepare(`
    SELECT COUNT(DISTINCT COALESCE(t.app_user_id, 'token:' || t.id)) as total_groups
    FROM sessions s
    JOIN tokens t ON s.token_id = t.id
    JOIN instances i ON t.instance_id = i.id
    WHERE (? = '' OR LOWER(t.username) LIKE LOWER(?) ESCAPE '\\' OR LOWER(i.instance_url) LIKE LOWER(?) ESCAPE '\\')
  `).get(q, qLike, qLike) as { total_groups: number }

  const groupKeys = db.prepare(`
    SELECT COALESCE(t.app_user_id, 'token:' || t.id) as group_key
    FROM sessions s
    JOIN tokens t ON s.token_id = t.id
    JOIN instances i ON t.instance_id = i.id
    WHERE (? = '' OR LOWER(t.username) LIKE LOWER(?) ESCAPE '\\' OR LOWER(i.instance_url) LIKE LOWER(?) ESCAPE '\\')
    GROUP BY group_key
    ORDER BY MAX(s.last_used_at) DESC
    LIMIT ? OFFSET ?
  `).all(q, qLike, qLike, limit, offset) as { group_key: string }[]

  const rows: {
    token_id: string
    app_user_id: string | null
    last_used_at: number
    username: string | null
    display_name: string | null
    role: string | null
    instance_url: string
    app_role: string
    is_self: number
  }[] = groupKeys.length === 0 ? [] : (() => {
    const placeholders = groupKeys.map(() => '?').join(',')
    return db.prepare(`
      SELECT t.id as token_id, t.app_user_id, MAX(s.last_used_at) as last_used_at,
             t.username, t.display_name, t.role,
             i.instance_url,
             COALESCE(ar.role, 'user') as app_role,
             MAX(CASE WHEN s.id = ? THEN 1 ELSE 0 END) as is_self
      FROM sessions s
      JOIN tokens t ON s.token_id = t.id
      JOIN instances i ON t.instance_id = i.id
      LEFT JOIN app_user_roles ar ON ar.app_user_id = t.app_user_id
      WHERE COALESCE(t.app_user_id, 'token:' || t.id) IN (${placeholders})
      GROUP BY t.id
      ORDER BY MAX(s.last_used_at) DESC
    `).all(ownSessionId ? hashSessionId(ownSessionId) : null, ...groupKeys.map(g => g.group_key)) as typeof rows
  })()

  const hasOwner = !!db.prepare("SELECT 1 FROM app_user_roles WHERE role = 'owner'").get()
  const selfAppUserId = req.session!.token.app_user_id
  res.json({
    sessions: rows.map(r => ({ ...r, is_self: !!r.is_self })),
    has_owner: hasOwner,
    // Mirrors POST /app/claim-owner's rule so the UI never offers a claim
    // the server will refuse.
    can_claim_owner: !hasOwner && selfAppUserId != null && isFirstAppUser(selfAppUserId),
    total_groups,
    page,
    limit,
  })
})

router.delete('/app/sessions/:tokenId', (req: Request, res: Response) => {
  if (!requireAppAdminOrOwner(req, res)) return
  const tokenId = req.params.tokenId as string
  if (!tokenId) { res.status(400).json({ error: 'Invalid token id' }); return }
  const self = req.session!
  if (self.token.id === tokenId) {
    res.status(400).json({ error: 'Cannot revoke your own session' })
    return
  }
  const token = db.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenId)
  if (!token) { res.status(404).json({ error: 'Token not found' }); return }
  if (!mayActOnAppUsers(req, res, [appUserIdForToken(tokenId)])) return
  const { changes } = db.prepare('DELETE FROM sessions WHERE token_id = ?').run(tokenId)
  logSessionsEnded('sessions revoked by an app admin', changes, `token ${tokenId}`)
  res.json({ ok: true })
})

// DELETE /api/app/tokens/:tokenId — force re-auth: clear token + sessions but keep role
router.delete('/app/tokens/:tokenId', (req: Request, res: Response) => {
  if (!requireAppAdminOrOwner(req, res)) return
  const tokenId = req.params.tokenId as string
  if (!tokenId) { res.status(400).json({ error: 'Invalid token id' }); return }
  const self = req.session!
  if (self.token.id === tokenId) {
    res.status(400).json({ error: 'Cannot clear your own token' })
    return
  }
  if (!mayActOnAppUsers(req, res, [appUserIdForToken(tokenId)])) return
  const instanceId = db.prepare('SELECT instance_id FROM tokens WHERE id = ?').pluck().get(tokenId) as string | undefined
  if (!instanceId) { res.status(404).json({ error: 'Token not found' }); return }
  // Signed out, not deleted: the row keeps them the same app user on re-auth,
  // but they act for no one until they sign in again, and
  // no tool resumes as them: an admin removed them, so each must be chosen again.
  db.transaction(() => removeFromTools(tokenId, 'signed out by an app admin'))()
  // Open dashboards show who each tool runs as.
  broadcastState(instanceId)
  res.json({ ok: true })
})

// --- App user blocks ---
router.get('/app/blocked', (req: Request, res: Response) => {
  if (!requireAppAdminOrOwner(req, res)) return
  const rows = db.prepare('SELECT * FROM blocked_app_users ORDER BY created_at DESC').all()
  res.json(rows)
})

// Takes the token row from /app/sessions, so the block lands on that user's
// own instance rather than the caller's.
router.post('/app/blocked', (req: Request, res: Response) => {
  if (!requireAppAdminOrOwner(req, res)) return
  const { token_id: tokenId } = (req.body ?? {}) as { token_id?: unknown }
  const self = req.session!
  if (typeof tokenId !== 'string' || !tokenId) {
    res.status(400).json({ error: 'token_id required' })
    return
  }
  const target = db.prepare(`
    SELECT t.id, t.username, t.display_name, t.app_user_id, i.instance_url FROM tokens t
    JOIN instances i ON t.instance_id = i.id
    WHERE t.id = ?
  `).get(tokenId) as { id: string; username: string | null; display_name: string | null; app_user_id: string | null; instance_url: string } | undefined
  if (!target) { res.status(404).json({ error: 'Token not found' }); return }
  if (!target.username) { res.status(400).json({ error: 'This account has no username to block' }); return }
  if (target.id === self.token.id || (target.app_user_id != null && target.app_user_id === self.token.app_user_id)) {
    res.status(400).json({ error: 'Cannot block yourself' })
    return
  }
  const { username, instance_url: instanceUrl, display_name } = target
  const targets = db.prepare(`
    SELECT t.app_user_id FROM tokens t
    JOIN instances i ON t.instance_id = i.id
    WHERE t.username = ? AND i.instance_url = ?
  `).all(username, instanceUrl) as { app_user_id: string | null }[]
  if (!mayActOnAppUsers(req, res, targets.map(t => t.app_user_id))) return
  // Signed out like an admin's sign-out, so no tool keeps acting as them.
  const blocked = db.prepare(`
    SELECT t.id, t.instance_id FROM tokens t
    JOIN instances i ON t.instance_id = i.id
    WHERE t.username = ? AND i.instance_url = ?
  `).all(username, instanceUrl) as { id: string; instance_id: string }[]
  // One transaction, so they're never signed out but left unblocked.
  db.transaction(() => {
    for (const { id } of blocked) removeFromTools(id, 'blocked by an app admin')
    // created_at is bound explicitly rather than left to the column's
    // DEFAULT (unixepoch()) — an omitted column left for ON CONFLICT's
    // excluded.<col> to reference still resolves through that DB-side "now"
    // call on every re-block, which is exactly the runtime dialect
    // dependency this table's original INSERT OR REPLACE was converted to
    // remove (see DATABASE_PORTABILITY_PLAN.md). Resetting it on conflict
    // is intentional — matches old REPLACE's delete+reinsert semantics.
    db.prepare(`
      INSERT INTO blocked_app_users (id, username, instance_url, display_name, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (username, instance_url) DO UPDATE SET
        id = excluded.id, display_name = excluded.display_name, created_at = excluded.created_at
    `).run(newId(), username, instanceUrl, display_name ?? null, nowUnix())
  })()
  for (const instanceId of new Set(blocked.map((b) => b.instance_id))) broadcastState(instanceId)
  res.json({ ok: true })
})

router.delete('/app/blocked/:id', (req: Request, res: Response) => {
  if (!requireAppAdminOrOwner(req, res)) return
  const id = req.params.id
  const result = db.prepare('DELETE FROM blocked_app_users WHERE id = ?').run(id)
  if (result.changes === 0) { res.status(404).json({ error: 'Not found' }); return }
  res.json({ ok: true })
})

// --- App user roles ---
// Note: multiple `owner` rows are intentional — promoting another user to
// owner doesn't demote the existing one. The "first user becomes owner"
// rule (in /auth/callback) only seeds an initial owner; afterwards owners
// can co-exist so the role survives one operator stepping away.
router.put('/app/roles', (req: Request, res: Response) => {
  const self = req.session!
  if (getAppRole(self) !== 'owner') {
    res.status(403).json({ error: 'Only the owner can manage roles' })
    return
  }
  const { app_user_id: targetAppUserId, role } = req.body as { app_user_id: string; role: string }
  if (!targetAppUserId || !role) {
    res.status(400).json({ error: 'app_user_id and role required' })
    return
  }
  if (!['owner', 'admin', 'user'].includes(role)) {
    res.status(400).json({ error: 'Role must be owner, admin, or user' })
    return
  }
  if (targetAppUserId === self.token.app_user_id) {
    res.status(400).json({ error: 'Cannot change your own role' })
    return
  }
  if (!db.prepare('SELECT 1 FROM app_users WHERE id = ?').get(targetAppUserId)) {
    res.status(404).json({ error: 'App user not found' })
    return
  }
  db.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?) ON CONFLICT (app_user_id) DO UPDATE SET role = excluded.role').run(targetAppUserId, role)
  res.json({ ok: true })
})

// --- Claim ownership (only when no owner exists) ---
router.post('/app/claim-owner', (req: Request, res: Response) => {
  const self = req.session!
  if (!self.token.app_user_id) {
    res.status(400).json({ error: 'No app user on session' })
    return
  }
  const ownerExists = db.prepare("SELECT 1 FROM app_user_roles WHERE role = 'owner'").get()
  if (ownerExists) {
    res.status(409).json({ error: 'An owner already exists' })
    return
  }
  // Only the first person ever to use the app may claim — the same rule
  // /auth/callback applies to automatic ownership. Otherwise an owner
  // disconnecting their last instance (which drops their role row) would
  // let any signed-in user take over the whole app.
  if (!isFirstAppUser(self.token.app_user_id)) {
    res.status(403).json({ error: 'Ownership can only be claimed by the first user of this app' })
    return
  }
  db.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?) ON CONFLICT (app_user_id) DO UPDATE SET role = excluded.role').run(self.token.app_user_id, 'owner')
  res.json({ ok: true })
})

export default router
