import * as Sentry from '@sentry/node'
import { randomUUID } from 'node:crypto'
import { fetch } from 'undici'
import {
  listEnabledNotificationChannelsForDispatch,
  recordChannelDispatchResult,
  type NotificationChannelWithSecret,
} from '../db/notification-channels.js'
import { assertPublicHostname, hardenedAgent, hardenedLookup, findSsrfInChain, SsrfBlockedError } from '../ssrf.js'
import { getScannerEntitlements } from '../entitlements-hooks.js'
import type { NotifyEvent, RenderedMessage } from './types.js'
import { renderEvent } from './render.js'
import { buildSlackPayload } from './slack.js'
import { buildDiscordPayload } from './discord.js'
import { buildZulipPayload } from './zulip.js'
import { buildMatrixContent } from './matrix.js'

export type { NotifyEvent, ScannerActionEvent } from './types.js'
// Re-exported for tests that import hardenedLookup from this module.
export { hardenedLookup }

const REQUEST_TIMEOUT_MS = 8_000

interface OutboundRequest {
  url: string
  method: 'POST' | 'PUT'
  headers: Record<string, string>
  body: string
}

// Turns a channel + rendered message into the concrete HTTP request.
// Webhook kinds POST JSON to the stored URL; Matrix PUTs an
// m.room.message with a Bearer token. dispatchToChannel runs its
// SSRF/https checks against the returned URL.
function buildRequestFor(
  channel: NotificationChannelWithSecret,
  msg: RenderedMessage,
): OutboundRequest {
  const json = { 'Content-Type': 'application/json' }
  switch (channel.kind) {
    case 'slack':   return { url: channel.webhook_url, method: 'POST', headers: json, body: JSON.stringify(buildSlackPayload(msg)) }
    case 'discord': return { url: channel.webhook_url, method: 'POST', headers: json, body: JSON.stringify(buildDiscordPayload(msg)) }
    case 'zulip':   return { url: channel.webhook_url, method: 'POST', headers: json, body: JSON.stringify(buildZulipPayload(msg)) }
    case 'matrix': {
      if (!channel.config) throw new Error('Matrix channel is missing room/token config')
      // Strip trailing slash to support homeservers mounted at a path prefix.
      const base = channel.webhook_url.replace(/\/$/, '')
      // A fresh txn id per send; idempotency isn't important for fire-and-forget.
      const txn = randomUUID()
      const url = `${base}/_matrix/client/v3/rooms/${encodeURIComponent(channel.config.room)}/send/m.room.message/${txn}`
      return {
        url,
        method: 'PUT',
        headers: { ...json, Authorization: `Bearer ${channel.config.token}` },
        body: JSON.stringify(buildMatrixContent(msg)),
      }
    }
  }
}

function describeError(err: unknown): string {
  if (err instanceof Error) {
    const cause = err.cause instanceof Error ? `: ${err.cause.message}` : ''
    return `${err.message}${cause}`
  }
  return 'Unknown error'
}

// Discord/Slack/Zulip 429s carry a retry_after telling us exactly when the
// bucket clears. Prefer that over the generic Retry-After header, and clamp
// it so a misbehaving endpoint can't stall a channel's dispatch queue for long.
const MAX_RETRY_AFTER_MS = 10_000

function parseRetryAfterMs(body: string, header: string | null): number {
  let seconds: number | undefined
  try {
    const parsed = JSON.parse(body) as { retry_after?: unknown }
    if (typeof parsed.retry_after === 'number') seconds = parsed.retry_after
  } catch { /* not a JSON body, e.g. Slack/Zulip 429s */ }
  if (seconds === undefined && header !== null) {
    const h = Number(header)
    if (Number.isFinite(h)) seconds = h
  }
  if (seconds === undefined || !Number.isFinite(seconds)) seconds = 1
  return Math.min(Math.max(seconds, 0) * 1000, MAX_RETRY_AFTER_MS)
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// Throws on failure after recording the error on the channel row so callers
// (sendTest) can convert it into a user-facing result. The fan-out path in
// notify() catches and logs.
//
// A 429 is retried in place (bounded) since the provider is telling us the
// exact moment the rate limit clears rather than rejecting the message —
// treating it as a terminal failure like any other non-2xx would silently
// drop notifications that a few seconds' wait would have delivered.
const MAX_429_RETRIES = 3

async function dispatchToChannel(
  channel: NotificationChannelWithSecret,
  msg: RenderedMessage,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    let res: Awaited<ReturnType<typeof fetch>>
    try {
      // buildRequestFor is inside the try so a missing Matrix config throws here
      // and is recorded via recordChannelDispatchResult like any other failure.
      const req = buildRequestFor(channel, msg)
      // Pre-flight rejects obvious private hostnames before we even try to
      // connect. The hardened agent below catches the DNS-rebind case at
      // actual TCP connect time.
      const parsed = new URL(req.url)
      if (parsed.protocol !== 'https:') throw new Error(`Refusing non-https webhook URL`)
      await assertPublicHostname(parsed.hostname)
      res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        dispatcher: hardenedAgent,
      })
    } catch (err) {
      const ssrf = err instanceof SsrfBlockedError ? err : findSsrfInChain(err)
      const reason = ssrf ? `Blocked: ${ssrf.message}` : describeError(err)
      await recordChannelDispatchResult(channel.id, reason)
      throw err instanceof Error ? err : new Error(reason)
    }
    if (!res.ok) {
      const raw = await res.text().catch(() => '')
      if (res.status === 429 && attempt < MAX_429_RETRIES) {
        await sleep(parseRetryAfterMs(raw, res.headers.get('retry-after')))
        continue
      }
      // For Matrix, scrub the bot token from the response body before storing —
      // a misconfigured proxy could echo the Authorization header back.
      const body = channel.kind === 'matrix' && channel.config
        ? raw.replaceAll(channel.config.token, '[REDACTED]').replaceAll(encodeURIComponent(channel.config.token), '[REDACTED]').slice(0, 200)
        : raw.slice(0, 200)
      const reason = `HTTP ${res.status} ${body}`.trim()
      await recordChannelDispatchResult(channel.id, reason)
      throw new Error(reason)
    }
    await recordChannelDispatchResult(channel.id, null)
    return
  }
}

// Per-channel serialised queue so a scanner run that fires 10 events at the
// same Discord doesn't hammer it with 10 parallel POSTs. Each channel has its
// own tail-promise; new dispatches chain after it.
const channelQueues = new Map<number, Promise<void>>()

function enqueueDispatch(channel: NotificationChannelWithSecret, msg: RenderedMessage): void {
  const prev = channelQueues.get(channel.id) ?? Promise.resolve()
  const next = prev.then(() => dispatchToChannel(channel, msg).catch(err => {
    console.error(`[notify] channel=${channel.id} (${channel.kind}) instanceId=${channel.instance_id} failed:`, err)
    Sentry.withScope(scope => {
      scope.setTag('notification_kind', channel.kind)
      scope.setTag('instanceId', String(channel.instance_id))
      Sentry.captureException(err)
    })
  }))
  channelQueues.set(channel.id, next)
  // Drop the entry once this dispatch settles AND it's still the tail —
  // otherwise we'd evict a freshly-enqueued follow-up.
  void next.finally(() => {
    if (channelQueues.get(channel.id) === next) channelQueues.delete(channel.id)
  })
}

// Fire-and-forget fan-out. Wrapped in try/catch so a DB or decrypt failure
// (e.g. encryption not initialised in some test context) never propagates
// back to recordScannerAction's caller.
//
// filterChannel, when given, narrows the recipient set beyond the
// event-kind subscription match — e.g. account.created dedup: a channel
// also subscribed to scanner_action gets the (more informative)
// scanner_action message once the scanner acts, so it's excluded here;
// a channel subscribed to account_registered only always gets it, since it
// would otherwise never hear about this account at all.
export async function notify(
  event: NotifyEvent,
  filterChannel?: (channel: NotificationChannelWithSecret) => boolean,
): Promise<void> {
  let channels: NotificationChannelWithSecret[]
  try {
    // Inside the try: callers fire-and-forget, so a DB error here must not reject.
    if (!getScannerEntitlements(event.instanceId).notificationsEnabled) return
    channels = await listEnabledNotificationChannelsForDispatch(event.instanceId, event.kind)
  } catch (err) {
    console.error(`[notify] failed to load channels for instance ${event.instanceId}:`, err)
    return
  }
  if (filterChannel) channels = channels.filter(filterChannel)
  if (channels.length === 0) return

  let msg: RenderedMessage
  try {
    msg = renderEvent(event)
  } catch (err) {
    console.error(`[notify] failed to render event for instance ${event.instanceId}:`, err)
    return
  }

  for (const channel of channels) enqueueDispatch(channel, msg)
}

// Direct send for the "Test" button — returns a resolved status so the UI
// can show success/error inline.
export async function sendTest(
  channel: NotificationChannelWithSecret,
  instanceUrl: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const msg = renderEvent({
    kind: 'scanner_action',
    instanceId: channel.instance_id,
    instanceUrl,
    action: 'silenced',
    source: 'scanner',
    trigger: 'manual',
    accountId: 'test-account',
    username: 'test_user',
    score: 75,
    rawScore: 72,
    reasons: ['Test notification — this account does not exist', 'Disposable email domain', 'Empty bio'],
    beforeState: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
    thresholds: { silence: 70, freeze: 85, suspend: 95 },
    actorUsername: null,
  })
  try {
    await dispatchToChannel(channel, msg)
    return { ok: true }
  } catch (err) {
    const ssrf = err instanceof SsrfBlockedError ? err : findSsrfInChain(err)
    return { ok: false, error: ssrf ? `Blocked: ${ssrf.message}` : describeError(err) }
  }
}
