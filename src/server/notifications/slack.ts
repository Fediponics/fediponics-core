import type { RenderedMessage } from './types.js'
import { clamp, messageFields } from './render.js'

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

// Slack rejects attachment field values over ~3000 chars or a total attachment
// block over 8000 chars.
const TITLE_MAX = 256

export function buildSlackPayload(msg: RenderedMessage): Record<string, unknown> {
  const fields = messageFields(msg, slackEscape).map(f => ({ title: f.label, value: f.value, short: f.short }))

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
