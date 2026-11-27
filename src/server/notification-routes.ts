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
  getNotificationChannelSafe,
  getNotificationChannelSummary,
  mergeMatrixChannelConfig,
  ChannelLimitError,
  MatrixConfigPatchError,
  type NotificationChannelKind,
  type MatrixConfig,
} from './db/notification-channels.js'
import './db/sessions.js'
import { sendTest } from './notifications/index.js'
import { NOTIFY_EVENT_KINDS, type NotifyEventKind } from './notifications/types.js'
import { reportSettingChanges } from './setting-change-hooks.js'
import { validId } from './route-params.js'

const router = Router()

// How a channel reads in the settings change record: never its address.
function describeChannel(c: { kind: string; label: string; enabled: boolean }): string {
  return `${c.kind}: ${c.label}${c.enabled ? '' : ' (disabled)'}`
}

const VALID_KINDS = new Set<NotificationChannelKind>(['slack', 'discord', 'zulip', 'matrix'])

// Parses the request's `events` field into a valid, non-empty NotifyEventKind[],
// or returns an error message. `events` is optional on both create and patch —
// omitting it means "leave as-is" on patch and "default" on create.
function parseEventsField(value: unknown): { events: NotifyEventKind[] } | { error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `events must be a non-empty array of: ${NOTIFY_EVENT_KINDS.join(', ')}` }
  }
  const events = value.filter((v): v is NotifyEventKind => typeof v === 'string' && (NOTIFY_EVENT_KINDS as string[]).includes(v))
  if (events.length !== value.length || events.length === 0) {
    return { error: `events must only contain: ${NOTIFY_EVENT_KINDS.join(', ')}` }
  }
  return { events }
}
const MAX_LABEL_LENGTH = 80
const MAX_ROOM_LENGTH = 255
const MAX_TOKEN_LENGTH = 2048

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

// Matrix room IDs are `!opaque:server.name`. We don't resolve `#alias` forms —
// they need an extra homeserver round-trip — so require the raw ID.
// % is rejected to prevent double-encoding when encodeURIComponent is applied
// at dispatch time (a pre-encoded room ID would encode % → %25).
function isValidRoom(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('!') && value.includes(':') && !value.includes('%') && value.length > 1 && value.length <= MAX_ROOM_LENGTH
}

function isValidToken(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TOKEN_LENGTH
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

router.get('/channels', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json({ channels: await listNotificationChannels(instanceId) })
})

// Same shape as the list: a saved webhook URL or Matrix token is write-only,
// like the IPQS and AbuseIPDB keys.
router.get('/channels/:id', async (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const channel = await getNotificationChannelSafe(id, instanceId)
  if (!channel) { res.status(404).json({ error: 'Channel not found' }); return }
  res.json({ channel })
})

router.post('/channels', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { kind, label, webhook_url, room, token, events } = req.body as {
    kind?: unknown; label?: unknown; webhook_url?: unknown; room?: unknown; token?: unknown; events?: unknown
  }

  if (typeof kind !== 'string' || !VALID_KINDS.has(kind as NotificationChannelKind)) {
    res.status(400).json({ error: 'kind must be one of: slack, discord, zulip, matrix' }); return
  }
  if (typeof label !== 'string' || label.trim().length === 0 || label.length > MAX_LABEL_LENGTH) {
    res.status(400).json({ error: `label is required (1–${MAX_LABEL_LENGTH} characters)` }); return
  }
  // For Matrix, webhook_url is the homeserver base URL; room + token complete it.
  if (!isHttpsUrl(webhook_url)) {
    res.status(400).json({ error: kind === 'matrix' ? 'homeserver must be a valid https:// URL' : 'webhook_url must be a valid https:// URL' }); return
  }

  let config: MatrixConfig | null = null
  if (kind === 'matrix') {
    if (!isValidRoom(room)) {
      res.status(400).json({ error: 'room must be a Matrix room ID starting with ! (not a #alias)' }); return
    }
    if (!isValidToken(token)) {
      res.status(400).json({ error: 'token (Matrix bot access token) is required' }); return
    }
    config = { room: room.trim(), token: token.trim() }
  }

  let eventKinds: NotifyEventKind[] | undefined
  if (events !== undefined) {
    const parsed = parseEventsField(events)
    if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return }
    eventKinds = parsed.events
  }

  try {
    const channel = await addNotificationChannel(instanceId, kind as NotificationChannelKind, label.trim(), webhook_url, config, eventKinds)
    reportSettingChanges(req.session!, [{ setting: 'notification_channel', from: null, to: describeChannel(channel) }])
    res.json({ channel })
  } catch (err) {
    if (err instanceof ChannelLimitError) { res.status(400).json({ error: err.message }); return }
    throw err
  }
})

router.patch('/channels/:id', async (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id

  const body = req.body as Record<string, unknown>
  const patch: { label?: string; webhook_url?: string; enabled?: boolean; events?: NotifyEventKind[] } = {}
  const before = await getNotificationChannelSummary(id, instanceId)
  // Where alerts go changed, even if the label didn't.
  const reportEdit = (after: { kind: string; label: string; enabled: boolean }) => {
    if (!before) return
    const moved = 'webhook_url' in body || 'room' in body || 'token' in body
    reportSettingChanges(req.session!, [{
      setting: 'notification_channel', from: describeChannel(before), to: describeChannel(after) + (moved ? ' (destination changed)' : ''),
    }])
  }

  if ('events' in body) {
    const parsed = parseEventsField(body.events)
    if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return }
    patch.events = parsed.events
  }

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
    // Otherwise the stored bot token would be sent to the new homeserver.
    if (before?.kind === 'matrix' && !('token' in body)) {
      res.status(400).json({ error: 'Enter the access token again to change the homeserver' }); return
    }
    patch.webhook_url = body.webhook_url
  }
  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') {
      res.status(400).json({ error: 'enabled must be a boolean' }); return
    }
    patch.enabled = body.enabled
  }

  // Matrix room/token: merge partial config atomically with any other patch
  // fields in a single transaction to prevent concurrent PATCHes from losing
  // one field's update.
  if ('room' in body || 'token' in body) {
    const partial: { room?: string; token?: string } = {}
    if ('room' in body) {
      if (!isValidRoom(body.room)) { res.status(400).json({ error: 'room must be a Matrix room ID starting with ! (not a #alias)' }); return }
      partial.room = (body.room as string).trim()
    }
    if ('token' in body) {
      if (!isValidToken(body.token)) { res.status(400).json({ error: 'token (Matrix bot access token) is required' }); return }
      partial.token = (body.token as string).trim()
    }
    let channel: Awaited<ReturnType<typeof mergeMatrixChannelConfig>>
    try {
      channel = await mergeMatrixChannelConfig(id, instanceId, partial, patch)
    } catch (err) {
      if (err instanceof MatrixConfigPatchError) { res.status(400).json({ error: err.message }); return }
      res.status(500).json({ error: 'Failed to read channel data' }); return
    }
    if (!channel) { res.status(404).json({ error: 'Channel not found' }); return }
    reportEdit(channel)
    res.json({ channel }); return
  }

  const channel = await updateNotificationChannel(id, instanceId, patch)
  if (!channel) { res.status(404).json({ error: 'Channel not found' }); return }
  reportEdit(channel)
  res.json({ channel })
})

router.delete('/channels/:id', async (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const channel = await getNotificationChannelSummary(id, instanceId)
  const ok = await deleteNotificationChannel(id, instanceId)
  if (!ok) { res.status(404).json({ error: 'Channel not found' }); return }
  if (channel) reportSettingChanges(req.session!, [{ setting: 'notification_channel', from: describeChannel(channel), to: null }])
  res.json({ ok: true })
})

router.post('/channels/:id/test', testRateLimit, async (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const instanceUrl = req.session!.instance.instance_url

  const channel = await getNotificationChannel(id, instanceId)
  if (!channel) { res.status(404).json({ error: 'Channel not found' }); return }

  const result = await sendTest(channel, instanceUrl)
  if (result.ok) res.json({ ok: true })
  else res.status(502).json({ error: result.error })
})

export default router
