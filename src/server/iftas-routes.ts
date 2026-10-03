// ─── Audience: per-instance IFTAS denylist subscriptions for the *Mastodon*
// admins/moderators who are this app's customers. Do NOT add
// `requireAppAdminOrOwner` here: that's for cross-tenant app-admin actions only.
import * as Sentry from '@sentry/node'
import { Router, Request, Response } from 'express'
import { IFTAS_CATALOG, getIftasCatalogList } from './iftas-catalog.js'
import {
  getIftasListStats, getIftasSubscriptions, setIftasSubscription,
  getIftasDomainActionsForInstance, getIftasDomainActionsCountForInstance, getIftasDomainActionById, resolveIftasDomainAction, reopenIftasDomainAction,
  getIftasEffectiveToken, getIftasPreferredTokenId, setIftasPreferredToken, getTokensForInstance, tokenBelongsToInstance,
  getIftasRateLimitPausedAt, getIftasActivityForInstance, getIftasActivityCountForInstance,
  type IftasActionStatus,
} from './db/index.js'
import { refreshAndSyncIftasList } from './iftas-tick.js'
import { backfillIftasSubscription, tryRecoverDuplicateBlock, broadcastIftasPendingCount } from './iftas-sync.js'
import { mastodonRequest } from './scanner-mastodon.js'
import { tokenHasScope } from '../shared/scope.js'
import { broadcastState } from './scanner.js'

const router = Router()

// e2e tests set this to '0' to disable the cooldown entirely — a naive
// `parseInt(...) || default` would treat that parsed 0 as falsy and silently
// keep the 1-hour default, so the fallback is applied at the string level instead.
const MANUAL_REFRESH_COOLDOWN_MS = parseInt(process.env.IFTAS_MANUAL_REFRESH_COOLDOWN_MS || String(60 * 60 * 1000), 10)

function paramString(v: string | string[]): string {
  return Array.isArray(v) ? v[0] : v
}

// GET /api/iftas/subscriptions
router.get('/subscriptions', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const subs = new Map(getIftasSubscriptions(instanceId).map((s) => [s.list_id, s]))
  const lists = IFTAS_CATALOG.map((list) => {
    const stats = getIftasListStats(list.id)
    const sub = subs.get(list.id)
    return {
      id: list.id,
      name: list.name,
      description: list.description,
      docs_url: list.docsUrl,
      enabled: sub?.enabled ?? false,
      auto_apply: sub?.auto_apply ?? false,
      entry_count: stats.entryCount,
      last_fetched_at: stats.lastFetchedAt,
      last_error: stats.lastError,
    }
  })
  // Instance-level, not per-list: see getIftasRateLimitPausedAt: so an
  // admin can tell "paused, resuming automatically" apart from "there's
  // simply nothing new right now" while the queue is quiet.
  res.json({ lists, rate_limited_at: getIftasRateLimitPausedAt(instanceId) })
})

// PUT /api/iftas/subscriptions/:listId
router.put('/subscriptions/:listId', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const listId = paramString(req.params.listId)
  if (!getIftasCatalogList(listId)) { res.status(404).json({ error: 'Unknown list' }); return }
  const { enabled, auto_apply } = req.body as { enabled?: boolean; auto_apply?: boolean }

  const before = getIftasSubscriptions(instanceId).find((s) => s.list_id === listId)
  // A caller that omits a field means "leave it alone": fall back to the
  // existing value first, and only to false when there's no prior row at all.
  const sub = setIftasSubscription(instanceId, listId, {
    enabled: enabled ?? before?.enabled ?? false,
    autoApply: auto_apply ?? before?.auto_apply ?? false,
  })

  // Re-sync whenever this instance newly stands to gain from it: turning the
  // subscription on (a first-time subscriber to an established list would
  // otherwise see nothing until the list next changes), or turning auto_apply
  // on for a list that already has a backlog sitting in the review queue
  // (applyOneNewEntry treats a merge into an already-pending, non-conflicted
  // suggestion as newly auto-apply-eligible, so this also retroactively
  // applies that backlog rather than only affecting future entries).
  const justEnabled = sub.enabled && !(before?.enabled ?? false)
  const justAutoApplied = sub.enabled && sub.auto_apply && !(before?.auto_apply ?? false)
  if (justEnabled || justAutoApplied) {
    backfillIftasSubscription(instanceId, listId).catch((err) => {
      console.error(`[iftas:${instanceId}] Sync failed for ${listId}:`, err)
      Sentry.captureException(err)
    })
  }

  // Whether ANY list is enabled here feeds isTokenInUseByAnyFeature —
  // broadcast so every open dashboard tab's Sign-out indicator updates,
  // not just the one that made the change.
  if (sub.enabled !== (before?.enabled ?? false)) {
    broadcastState(instanceId)
  }

  res.json(sub)
})

// GET /api/iftas/token: which token IFTAS's background sync uses for this
// instance, and every token available to pin instead. Independent of the
// bot scanner's own pin (getScannerPreferredTokenId): see getIftasEffectiveToken.
router.get('/token', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const current = getIftasEffectiveToken(instanceId)
  const preferredId = getIftasPreferredTokenId(instanceId)
  const available = getTokensForInstance(instanceId)
  res.json({ current_token_id: current?.id ?? null, preferred_token_id: preferredId, username: current?.username ?? null, available })
})

// POST /api/iftas/token: set IFTAS's preferred token (or null for "latest").
router.post('/token', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { token_id } = req.body as { token_id: string | null }
  if (token_id !== null && (typeof token_id !== 'string' || !tokenBelongsToInstance(token_id, instanceId))) {
    res.status(400).json({ error: 'token_id must be one of this instance\'s tokens, or null' })
    return
  }
  setIftasPreferredToken(instanceId, token_id)
  const current = getIftasEffectiveToken(instanceId)
  const available = getTokensForInstance(instanceId)
  // Pinning changes what counts as "in use" — broadcast so every open
  // dashboard tab's Sign-out indicator updates, not just this one.
  broadcastState(instanceId)
  res.json({ current_token_id: current?.id ?? null, preferred_token_id: token_id, username: current?.username ?? null, available })
})

// POST /api/iftas/refresh/:listId: manual "check now", cooled down globally
// per list since the list content (and thus the point of refreshing) is
// shared by every subscribed instance, not just the caller's.
router.post('/refresh/:listId', (req: Request, res: Response) => {
  const listId = paramString(req.params.listId)
  if (!getIftasCatalogList(listId)) { res.status(404).json({ error: 'Unknown list' }); return }

  const { lastFetchedAt } = getIftasListStats(listId)
  if (lastFetchedAt && Date.now() - lastFetchedAt * 1000 < MANUAL_REFRESH_COOLDOWN_MS) {
    res.status(429).json({ error: 'This list was refreshed recently, try again later.' })
    return
  }

  refreshAndSyncIftasList(listId).catch((err) => {
    console.error(`[iftas] Manual refresh failed for ${listId}:`, err)
    Sentry.captureException(err)
  })
  res.json({ started: true })
})

// GET /api/iftas/queue?status=pending: capped so a first-time subscribe to
// a large list can't return one unbounded payload; `total` tells the UI
// whether it's showing everything or just the first page of it.
const QUEUE_LIMIT = 500

const VALID_QUEUE_STATUSES: ReadonlySet<string> = new Set(['pending', 'applied', 'dismissed'] satisfies IftasActionStatus[])

router.get('/queue', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const rawStatus = req.query.status
  if (rawStatus !== undefined) {
    // A repeated query key (?status=pending&status=x) makes Express hand
    // back an array here — reject it explicitly with a 400 rather than
    // letting it reach better-sqlite3's bind params, which throws on
    // anything but a string/number/bigint/buffer/null and would otherwise
    // surface as an unhandled 500.
    if (typeof rawStatus !== 'string' || !VALID_QUEUE_STATUSES.has(rawStatus)) {
      res.status(400).json({ error: 'Invalid status filter' })
      return
    }
  }
  const status = rawStatus as IftasActionStatus | undefined
  const actions = getIftasDomainActionsForInstance(instanceId, status, QUEUE_LIMIT)
  const total = getIftasDomainActionsCountForInstance(instanceId, status)
  res.json({ actions, total })
})

// GET /api/iftas/activity: what the subscriptions have actually done here
// lately (blocks applied/removed, suggestions dismissed), newest first.
const ACTIVITY_WINDOW_DAYS = 90
const ACTIVITY_LIMIT = 200

router.get('/activity', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const since = Math.floor(Date.now() / 1000) - ACTIVITY_WINDOW_DAYS * 24 * 60 * 60
  const actions = getIftasActivityForInstance(instanceId, since, ACTIVITY_LIMIT)
  const total = getIftasActivityCountForInstance(instanceId, since)
  res.json({ actions, total, window_days: ACTIVITY_WINDOW_DAYS })
})

function loadPendingAction(req: Request, res: Response) {
  const instanceId = req.session!.instance.id
  const action = getIftasDomainActionById(instanceId, paramString(req.params.actionId))
  if (!action) { res.status(404).json({ error: 'Not found' }); return null }
  if (action.status !== 'pending') { res.status(409).json({ error: 'Already resolved' }); return null }
  return action
}

// Approve/remove-block make the Mastodon write with the caller's own session
// token (not the pinned IFTAS one), so they need their own gate: without
// this a moderator-role session with a read-only token would only find out
// its token can't do the job from Mastodon's own 403, after the action's
// domain/severity had already round-tripped over the network.
function requireWriteScope(req: Request, res: Response): boolean {
  if (tokenHasScope(req.session!.token.scope, 'admin:write')) return true
  // Same { error: 'elevation_required' } contract mastodon-proxy.ts uses: apiFetch
  // recognizes it and offers to send the admin to /auth/elevate, instead of this
  // showing up as just another generic error toast.
  res.status(403).json({ error: 'elevation_required', needed: 'admin:write' })
  return false
}

// POST /api/iftas/queue/:actionId/approve: applies a suggested block.
router.post('/queue/:actionId/approve', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const action = loadPendingAction(req, res)
  if (!action) return
  if (action.kind !== 'new') { res.status(400).json({ error: 'Only new-entry suggestions can be approved' }); return }
  if (!requireWriteScope(req, res)) return

  const severity = action.suggested_severity ?? 'suspend'
  try {
    const result = await mastodonRequest(req.session!.instance.instance_url, req.session!.token.access_token, '/api/v1/admin/domain_blocks', 'POST', {
      domain: action.domain,
      severity,
      public_comment: action.suggested_public_comment ?? undefined,
      reject_media: action.reject_media,
      reject_reports: action.reject_reports,
      obfuscate: action.obfuscate,
    }) as { id: string }
    resolveIftasDomainAction(instanceId, action.id, {
      status: 'applied', resolvedBy: req.session!.token.username,
      mastodonBlockId: result.id, appliedSeverity: action.suggested_severity, appliedPublicComment: action.suggested_public_comment,
    })
    broadcastIftasPendingCount(instanceId)
    res.json({ ok: true })
  } catch (err) {
    // A domain that got blocked through some other path (another list's
    // auto-apply, a manual block) between being queued and this click would
    // otherwise 502 here every time: see tryRecoverDuplicateBlock. The
    // upgrade context is what lets this route (unlike the background
    // auto-apply path) actually escalate an existing weaker block via PUT —
    // a human just explicitly clicked Approve on this exact suggestion, so
    // silently leaving it pending with the same conflict note it already
    // had (what used to happen here) would report success while doing
    // nothing.
    if (await tryRecoverDuplicateBlock(instanceId, action.id, req.session!.token.username, err, severity, {
      instanceUrl: req.session!.instance.instance_url, accessToken: req.session!.token.access_token,
      rejectMedia: action.reject_media, rejectReports: action.reject_reports,
      publicComment: action.suggested_public_comment, obfuscate: action.obfuscate,
    })) {
      broadcastIftasPendingCount(instanceId)
      res.json({ ok: true })
      return
    }
    console.error(`[iftas:${instanceId}] Approve failed for ${action.domain}:`, err)
    Sentry.captureException(err)
    res.status(502).json({ error: 'Failed to apply the block on Mastodon' })
  }
})

// POST /api/iftas/queue/:actionId/dismiss: no Mastodon call either way.
router.post('/queue/:actionId/dismiss', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const action = loadPendingAction(req, res)
  if (!action) return
  // A retraction carries its mastodon_block_id from creation time (there's
  // no later "apply" step that would set it), so it must be passed through
  // here explicitly: resolveIftasDomainAction's UPDATE always writes this
  // column, and omitting it would silently null out the block id a later
  // reopen + "Remove Block" would need.
  resolveIftasDomainAction(instanceId, action.id, { status: 'dismissed', resolvedBy: req.session!.token.username, mastodonBlockId: action.mastodon_block_id })
  broadcastIftasPendingCount(instanceId)
  res.json({ ok: true })
})

// POST /api/iftas/queue/:actionId/reopen: the only way back from a dismiss,
// which getDomainsWithResolvedAction otherwise treats as permanent.
router.post('/queue/:actionId/reopen', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const action = getIftasDomainActionById(instanceId, paramString(req.params.actionId))
  if (!action) { res.status(404).json({ error: 'Not found' }); return }
  if (action.status !== 'dismissed') { res.status(409).json({ error: 'Only dismissed items can be reopened' }); return }
  reopenIftasDomainAction(instanceId, action.id)
  broadcastIftasPendingCount(instanceId)
  res.json({ ok: true })
})

// POST /api/iftas/queue/:actionId/remove-block: retraction-only.
router.post('/queue/:actionId/remove-block', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const action = loadPendingAction(req, res)
  if (!action) return
  if (action.kind !== 'retraction') { res.status(400).json({ error: 'Only retractions can remove a block' }); return }
  if (!action.mastodon_block_id) { res.status(400).json({ error: 'No known block id to remove' }); return }
  if (!requireWriteScope(req, res)) return

  try {
    await mastodonRequest(req.session!.instance.instance_url, req.session!.token.access_token, `/api/v1/admin/domain_blocks/${action.mastodon_block_id}`, 'DELETE')
    resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: req.session!.token.username })
    broadcastIftasPendingCount(instanceId)
    res.json({ ok: true })
  } catch (err) {
    console.error(`[iftas:${instanceId}] Remove-block failed for ${action.domain}:`, err)
    Sentry.captureException(err)
    res.status(502).json({ error: 'Failed to remove the block on Mastodon' })
  }
})

export default router
