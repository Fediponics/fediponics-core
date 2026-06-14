// Per-instance notification channels. Auth is the Mastodon admin/moderator
// session gate (the standard /api session middleware) — these settings belong
// to the instance, not to a cross-tenant app role.
import { Router, Request, Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import {
  listNotificationChannels,
  addNotificationChannel,
  updateNotificationChannel,
  deleteNotificationChannel,
  getNotificationChannel,
  ChannelLimitError,
  type NotificationChannelKind,
} from './db/notification-channels.js'
import './db/sessions.js'
import { sendTest } from './notifications/index.js'

const router = Router()

const VALID_KINDS = new Set<NotificationChannelKind>(['slack', 'discord', 'zulip'])
const MAX_LABEL_LENGTH = 80

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function validId(param: string | string[]): number | null {
  if (Array.isArray(param)) return null
  const id = Number(param)
  return Number.isInteger(id) && id > 0 ? id : null
}

// Prevent a single session from queueing an unbounded stream of outbound
// webhook POSTs by repeatedly hitting the test button.
const testRateLimit = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many test requests, please slow down' },
})

router.get('/channels', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json({ channels: listNotificationChannels(instanceId) })
})

// Per-channel fetch that returns the decrypted webhook_url to the authenticated
// owner — used by the edit form. Kept separate from the list so GET /channels
// doesn't hand every credential to every list render.
router.get('/channels/:id', (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const channel = getNotificationChannel(id, instanceId)
  if (!channel) { res.status(404).json({ error: 'Channel not found' }); return }
  res.json({ channel })
})

router.post('/channels', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { kind, label, webhook_url } = req.body as { kind?: unknown; label?: unknown; webhook_url?: unknown }

  if (typeof kind !== 'string' || !VALID_KINDS.has(kind as NotificationChannelKind)) {
    res.status(400).json({ error: 'kind must be one of: slack, discord, zulip' }); return
  }
  if (typeof label !== 'string' || label.trim().length === 0 || label.length > MAX_LABEL_LENGTH) {
    res.status(400).json({ error: `label is required (1–${MAX_LABEL_LENGTH} characters)` }); return
  }
  if (!isHttpsUrl(webhook_url)) {
    res.status(400).json({ error: 'webhook_url must be a valid https:// URL' }); return
  }

  try {
    const channel = addNotificationChannel(instanceId, kind as NotificationChannelKind, label.trim(), webhook_url)
    res.json({ channel })
  } catch (err) {
    if (err instanceof ChannelLimitError) { res.status(400).json({ error: err.message }); return }
    throw err
  }
})

router.patch('/channels/:id', (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id

  const body = req.body as Record<string, unknown>
  const patch: { label?: string; webhook_url?: string; enabled?: boolean } = {}

  if ('label' in body) {
    if (typeof body.label !== 'string' || body.label.trim().length === 0 || body.label.length > MAX_LABEL_LENGTH) {
      res.status(400).json({ error: `label must be 1–${MAX_LABEL_LENGTH} characters` }); return
    }
    patch.label = body.label.trim()
  }
  if ('webhook_url' in body) {
    if (!isHttpsUrl(body.webhook_url)) {
      res.status(400).json({ error: 'webhook_url must be a valid https:// URL' }); return
    }
    patch.webhook_url = body.webhook_url
  }
  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') {
      res.status(400).json({ error: 'enabled must be a boolean' }); return
    }
    patch.enabled = body.enabled
  }

  const channel = updateNotificationChannel(id, instanceId, patch)
  if (!channel) { res.status(404).json({ error: 'Channel not found' }); return }
  res.json({ channel })
})

router.delete('/channels/:id', (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const ok = deleteNotificationChannel(id, instanceId)
  if (!ok) { res.status(404).json({ error: 'Channel not found' }); return }
  res.json({ ok: true })
})

router.post('/channels/:id/test', testRateLimit, async (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const instanceUrl = req.session!.instance.instance_url

  const channel = getNotificationChannel(id, instanceId)
  if (!channel) { res.status(404).json({ error: 'Channel not found' }); return }

  const result = await sendTest(channel, instanceUrl)
  if (result.ok) res.json({ ok: true })
  else res.status(502).json({ error: result.error })
})

export default router
