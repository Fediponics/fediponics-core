import type { RenderedMessage } from './types.js'

const COLOR_HEX: Record<RenderedMessage['color'], string> = {
  red:    '#dc2626',
  orange: '#ea580c',
  yellow: '#ca8a04',
  blue:   '#2563eb',
  gray:   '#6b7280',
}

// Slack treats `<url|text>` as a link and `<@user>` / `<!channel>` as mentions.
// Escape the three sentinels so user-controlled strings can't synthesise either.
// https://api.slack.com/reference/surfaces/formatting#escaping
function slackEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Slack rejects payloads where attachment field values exceed ~3000 chars or
// the total attachment block exceeds 8000 chars. Clamp conservatively per field
// so a pathological reason list can't cause a silent 400.
const TITLE_MAX = 256
const FIELD_VALUE_MAX = 1024

function clamp(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + '…'
}

export function buildSlackPayload(msg: RenderedMessage): Record<string, unknown> {
  const fields: Array<{ title: string; value: string; short: boolean }> = []
  if (msg.scoreLine) fields.push({ title: 'Score', value: clamp(slackEscape(msg.scoreLine.replace(/^Score:\s*/, '')), FIELD_VALUE_MAX), short: true })
  if (msg.thresholdLine) fields.push({ title: 'Thresholds', value: clamp(slackEscape(msg.thresholdLine.replace(/^Thresholds:\s*/, '')), FIELD_VALUE_MAX), short: true })
  if (msg.beforeStateLine) fields.push({ title: 'Previously', value: clamp(slackEscape(msg.beforeStateLine.replace(/^Previously:\s*/, '')), FIELD_VALUE_MAX), short: false })
  if (msg.reasons.length > 0) {
    fields.push({ title: 'Reasons', value: clamp(msg.reasons.map(r => `• ${slackEscape(r)}`).join('\n'), FIELD_VALUE_MAX), short: false })
  }
  fields.push({ title: 'Source', value: clamp(slackEscape(msg.sourceLine.replace(/^Source:\s*/, '')), FIELD_VALUE_MAX), short: true })

  return {
    text: clamp(slackEscape(msg.summary), TITLE_MAX),
    attachments: [
      {
        color: COLOR_HEX[msg.color],
        title: clamp(slackEscape(msg.title), TITLE_MAX),
        title_link: msg.link ?? undefined,
        fields,
        fallback: clamp(slackEscape(msg.summary), TITLE_MAX),
      },
    ],
  }
}
