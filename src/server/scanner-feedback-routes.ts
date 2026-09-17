// Scanner feedback submission + listing, split out of scanner-routes.ts.
// Mounted by that router at the same base path (/api/scanner). POST is
// per-instance (Mastodon admin/moderator); GET is cross-tenant app-admin/owner
// only, see the audience note at the top of scanner-routes.ts.
import { Router, Request, Response } from 'express'
import { saveFeedback, getFeedback } from './db/index.js'
import { requireAppAdminOrOwner } from './auth-roles.js'
import type { DryRunEntry } from './scanner-types.js'

const router = Router()

// Strictly normalises a user-submitted feedback entry into a DryRunEntry shape.
// Anything off-schema is dropped — guards downstream rendering against XSS.
function sanitizeFeedbackEntry(input: unknown): DryRunEntry | null {
  if (!input || typeof input !== 'object') return null
  const r = input as Record<string, unknown>
  const str = (v: unknown, max = 2000): string => typeof v === 'string' ? v.slice(0, max) : ''
  const nstr = (v: unknown, max = 2000): string | null => typeof v === 'string' ? v.slice(0, max) : null
  const num = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) ? v : 0
  const bool = (v: unknown): boolean => v === true
  const action = (v: unknown): DryRunEntry['predicted_action'] =>
    v === 'silenced' || v === 'frozen' || v === 'suspended' ? v : 'none'

  const status = (r.account_status ?? {}) as Record<string, unknown>
  const ipsArr = Array.isArray(r.ips) ? r.ips.slice(0, 50) : []
  const fieldsArr = Array.isArray(r.profile_fields) ? r.profile_fields.slice(0, 20) : []
  const reasonsArr = Array.isArray(r.reasons) ? r.reasons.slice(0, 50) : []

  return {
    account_id: str(r.account_id, 64),
    username: str(r.username, 200),
    email: str(r.email, 320),
    score: num(r.score),
    raw_score: num(r.raw_score),
    reasons: reasonsArr.map((x) => str(x, 500)),
    predicted_action: action(r.predicted_action),
    account_status: {
      suspended: bool(status.suspended),
      silenced: bool(status.silenced),
      disabled: bool(status.disabled),
      approved: bool(status.approved),
      confirmed: bool(status.confirmed),
    },
    created_at: str(r.created_at, 64),
    domain: nstr(r.domain, 253),
    ip: nstr(r.ip, 64),
    ip_country_code: typeof r.ip_country_code === 'string' && /^[A-Z]{2}$/.test(r.ip_country_code) ? r.ip_country_code : null,
    ips: ipsArr.map((e) => {
      const o = (e ?? {}) as Record<string, unknown>
      return { ip: str(o.ip, 64), used_at: str(o.used_at, 64) }
    }),
    invite_request: nstr(r.invite_request, 2000),
    display_name: str(r.display_name, 200),
    bio: str(r.bio, 4000),
    avatar: str(r.avatar, 500),
    header: str(r.header, 500),
    bot: bool(r.bot),
    profile_fields: fieldsArr.map((f) => {
      const o = (f ?? {}) as Record<string, unknown>
      return { name: str(o.name, 200), value: str(o.value, 2000), verified_at: nstr(o.verified_at, 64) }
    }),
    followers_count: num(r.followers_count),
    following_count: num(r.following_count),
    statuses_count: num(r.statuses_count),
    last_status_at: nstr(r.last_status_at, 64),
    dns: null,
    ip_reputation: null,
    email_reputation: null,
  }
}

// POST /api/scanner/feedback — submit feedback on a scanned account
router.post('/feedback', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { entry, note } = req.body as { entry?: unknown; note?: unknown }
  const sanitized = sanitizeFeedbackEntry(entry)
  if (!sanitized) {
    res.status(400).json({ error: 'entry is required' }); return
  }
  if (note !== undefined && typeof note !== 'string') {
    res.status(400).json({ error: 'note must be a string' }); return
  }
  await saveFeedback(instanceId, sanitized, (note as string)?.slice(0, 2000) ?? '')
  res.json({ ok: true })
})

// GET /api/scanner/feedback — list feedback submissions across ALL instances.
// App-admin/owner only: this is cross-tenant data (we use it to tune the
// scanner globally), not a Mastodon admin's own per-instance scanner state.
router.get('/feedback', async (req: Request, res: Response) => {
  if (!requireAppAdminOrOwner(req, res)) return
  res.json(await getFeedback())
})

export default router
