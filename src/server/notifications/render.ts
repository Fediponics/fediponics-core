import { SCANNER_ACTION_TRIGGER_LABEL } from '../../shared/scanner-action-types.js'
import type { NotifyEvent, RenderedMessage } from './types.js'

const ACTION_VERB: Record<string, { verb: string; emoji: string; color: RenderedMessage['color'] }> = {
  suspended:   { verb: 'Suspended',   emoji: '🚫', color: 'red' },
  frozen:      { verb: 'Froze',       emoji: '🧊', color: 'yellow' },
  silenced:    { verb: 'Silenced',    emoji: '🔇', color: 'orange' },
  sensitized:  { verb: 'Marked sensitive', emoji: '⚠️', color: 'orange' },
  unsuspended: { verb: 'Unsuspended', emoji: '✅', color: 'blue' },
  unfrozen:    { verb: 'Unfroze',     emoji: '✅', color: 'blue' },
  unsilenced:  { verb: 'Unsilenced',  emoji: '✅', color: 'blue' },
  approved:    { verb: 'Approved',    emoji: '✅', color: 'blue' },
  rejected:    { verb: 'Rejected',    emoji: '🗑️', color: 'gray' },
}

function hostnameOf(url: string): string {
  try { return new URL(url).hostname } catch { return url }
}

// null when APP_URL isn't configured or isn't a valid URL — link stays null
// in the rendered message rather than pointing somewhere broken.
function appOrigin(): string | null {
  if (!process.env.APP_URL) return null
  try { return new URL(process.env.APP_URL).origin } catch { return null }
}

function accountLink(appBase: string | null, host: string, accountId: string): string | null {
  return appBase ? `${appBase}/${host}/accounts/${accountId}` : null
}

export function renderEvent(event: NotifyEvent): RenderedMessage {
  if (event.kind === 'account_registered') {
    const host = hostnameOf(event.instanceUrl)
    const userTag = event.username ? `@${event.username}` : event.accountId
    const link = accountLink(appOrigin(), host, event.accountId)
    return {
      title: `🆕 New account ${userTag} on ${host}`,
      summary: `New account ${userTag} registered on ${host}`,
      reasons: [],
      scoreLine: null,
      thresholdLine: null,
      beforeStateLine: null,
      sourceLine: 'Source: signup webhook',
      link,
      color: 'blue',
    }
  }
  if (event.kind !== 'scanner_action') {
    // Exhaustiveness — keep compiler happy if new kinds are added.
    throw new Error(`Unknown notify event kind`)
  }
  const meta = ACTION_VERB[event.action] ?? { verb: event.action, emoji: '•', color: 'gray' as const }
  const host = hostnameOf(event.instanceUrl)
  const userTag = event.username ? `@${event.username}` : event.accountId
  const title = `${meta.emoji} ${meta.verb} ${userTag} on ${host}`
  const summary = `${meta.verb} ${userTag} on ${host}`

  const reasons = event.reasons && event.reasons.length > 0 ? event.reasons.slice(0, 12) : []

  let scoreLine: string | null = null
  if (event.score !== null) {
    if (event.rawScore !== null && event.rawScore !== event.score) {
      scoreLine = `Score: ${event.score} (raw ${event.rawScore})`
    } else {
      scoreLine = `Score: ${event.score}`
    }
  }

  let thresholdLine: string | null = null
  if (event.thresholds) {
    const t = event.thresholds
    // A reject/approve is decided by the pending thresholds alone.
    const pending = [t.approve != null ? `approve ${t.approve}` : null, t.reject != null ? `reject ${t.reject}` : null].filter(Boolean)
    thresholdLine = pending.length
      ? `Thresholds: ${pending.join(' · ')}`
      : `Thresholds: silence ${t.silence} · freeze ${t.freeze} · suspend ${t.suspend}`
  }

  let beforeStateLine: string | null = null
  if (event.beforeState) {
    const s = event.beforeState
    const flags = [
      s.suspended ? 'suspended' : null,
      s.silenced ? 'silenced' : null,
      s.disabled ? 'frozen' : null,
      !s.approved ? 'unapproved' : null,
      !s.confirmed ? 'unconfirmed' : null,
    ].filter(Boolean)
    if (flags.length > 0) beforeStateLine = `Previously: ${flags.join(', ')}`
  }

  const sourceLine = event.source === 'scanner'
    ? event.trigger
      ? `Source: scanner (${SCANNER_ACTION_TRIGGER_LABEL[event.trigger]})`
      : 'Source: scanner (automated)'
    : event.actorUsername
      ? `Source: admin (manual, by @${event.actorUsername})`
      : 'Source: admin (manual)'

  const link = accountLink(appOrigin(), host, event.accountId)

  return { title, summary, reasons, scoreLine, thresholdLine, beforeStateLine, sourceLine, link, color: meta.color }
}

// Discord and Slack both cap a field value at 1024 chars; trim conservatively so
// a pathological reason list can't get the request rejected.
const FIELD_VALUE_MAX = 1024

export function clamp(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + '…'
}

// The "Label: value" lines split into escaped, clamped fields for providers
// that render native key/value fields.
export function messageFields(msg: RenderedMessage, escape: (s: string) => string): { label: string; value: string; short: boolean }[] {
  const field = (label: string, value: string, short: boolean) => ({ label, value: clamp(value, FIELD_VALUE_MAX), short })
  const valueOf = (line: string) => escape(line.slice(line.indexOf(':') + 1).trim())
  const fields = []
  if (msg.scoreLine) fields.push(field('Score', valueOf(msg.scoreLine), true))
  if (msg.thresholdLine) fields.push(field('Thresholds', valueOf(msg.thresholdLine), true))
  if (msg.beforeStateLine) fields.push(field('Previously', valueOf(msg.beforeStateLine), false))
  if (msg.reasons.length > 0) fields.push(field('Reasons', msg.reasons.map(r => `• ${escape(r)}`).join('\n'), false))
  fields.push(field('Source', valueOf(msg.sourceLine), true))
  return fields
}
