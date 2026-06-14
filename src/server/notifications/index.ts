import * as Sentry from '@sentry/node'
import { fetch } from 'undici'
import {
  listEnabledNotificationChannelsForDispatch,
  recordChannelDispatchResult,
  type NotificationChannelWithSecret,
  type NotificationChannelKind,
} from '../db/notification-channels.js'
import { assertPublicHostname, hardenedAgent, hardenedLookup, findSsrfInChain, SsrfBlockedError } from '../ssrf.js'
import type { NotifyEvent, RenderedMessage } from './types.js'
import { renderEvent } from './render.js'
import { buildSlackPayload } from './slack.js'
import { buildDiscordPayload } from './discord.js'
import { buildZulipPayload } from './zulip.js'

export type { NotifyEvent, ScannerActionEvent } from './types.js'
// Re-exported for backwards compatibility with existing tests that import
// hardenedLookup from this module.
export { hardenedLookup }

const REQUEST_TIMEOUT_MS = 8_000

function buildPayloadFor(kind: NotificationChannelKind, msg: RenderedMessage): Record<string, unknown> {
  switch (kind) {
    case 'slack':   return buildSlackPayload(msg)
    case 'discord': return buildDiscordPayload(msg)
    case 'zulip':   return buildZulipPayload(msg)
  }
}

function describeError(err: unknown): string {
  if (err instanceof Error) {
    const cause = err.cause instanceof Error ? `: ${err.cause.message}` : ''
    return `${err.message}${cause}`
  }
  return 'Unknown error'
}

// Throws on failure after recording the error on the channel row so callers
// (sendTest) can convert it into a user-facing result. The fan-out path in
// notify() catches and logs.
async function dispatchToChannel(
  channel: NotificationChannelWithSecret,
  msg: RenderedMessage,
): Promise<void> {
  const payload = buildPayloadFor(channel.kind, msg)
  let res: Awaited<ReturnType<typeof fetch>>
  try {
    // Pre-flight rejects obvious private hostnames before we even try to
    // connect. The hardened agent below catches the DNS-rebind case at
    // actual TCP connect time.
    const parsed = new URL(channel.webhook_url)
    if (parsed.protocol !== 'https:') throw new Error(`Refusing non-https webhook URL`)
    await assertPublicHostname(parsed.hostname)
    res = await fetch(channel.webhook_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      dispatcher: hardenedAgent,
    })
  } catch (err) {
    const ssrf = err instanceof SsrfBlockedError ? err : findSsrfInChain(err)
    const reason = ssrf ? `Blocked: ${ssrf.message}` : describeError(err)
    recordChannelDispatchResult(channel.id, reason)
    throw err instanceof Error ? err : new Error(reason)
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    const reason = `HTTP ${res.status} ${body.slice(0, 200)}`.trim()
    recordChannelDispatchResult(channel.id, reason)
    throw new Error(reason)
  }
  recordChannelDispatchResult(channel.id, null)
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
  next.finally(() => {
    if (channelQueues.get(channel.id) === next) channelQueues.delete(channel.id)
  })
}

// Fire-and-forget fan-out. Wrapped in try/catch so a DB or decrypt failure
// (e.g. encryption not initialised in some test context) never propagates
// back to recordScannerAction's caller.
export function notify(event: NotifyEvent): void {
  let channels: NotificationChannelWithSecret[]
  try {
    channels = listEnabledNotificationChannelsForDispatch(event.instanceId)
  } catch (err) {
    console.error(`[notify] failed to load channels for instance ${event.instanceId}:`, err)
    return
  }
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
