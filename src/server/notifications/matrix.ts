import type { RenderedMessage } from './types.js'

// Matrix message content. Sends an m.notice (clients suppress
// notification loops for it) with a plaintext body and an HTML
// formatted_body — every user-controlled string must be escaped, like
// the Slack/Discord builders escape their own sentinels.
function htmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

// Matrix's allowed HTML subset renders <ul>/<li>; it does NOT reliably render
// <table> (notably ElementX mobile drops it). Keep to a heading + list layout.
export function buildMatrixContent(msg: RenderedMessage): Record<string, unknown> {
  const lines: string[] = []
  const html: string[] = []

  const titleHtml = msg.link
    ? `<a href="${htmlEscape(msg.link)}">${htmlEscape(msg.title)}</a>`
    : htmlEscape(msg.title)
  html.push(`<strong>${titleHtml}</strong>`)
  lines.push(msg.title + (msg.link ? ` — ${msg.link}` : ''))

  const items: string[] = []
  if (msg.scoreLine) items.push(msg.scoreLine)
  if (msg.thresholdLine) items.push(msg.thresholdLine)
  if (msg.beforeStateLine) items.push(msg.beforeStateLine)
  items.push(msg.sourceLine)

  html.push('<ul>' + items.map(i => `<li>${htmlEscape(i)}</li>`).join('') + '</ul>')
  for (const i of items) lines.push(i)

  if (msg.reasons.length > 0) {
    html.push('<strong>Reasons</strong>')
    html.push('<ul>' + msg.reasons.map(r => `<li>${htmlEscape(r)}</li>`).join('') + '</ul>')
    lines.push('Reasons:')
    for (const r of msg.reasons) lines.push(`• ${r}`)
  }

  return {
    msgtype: 'm.notice',
    body: lines.join('\n'),
    format: 'org.matrix.custom.html',
    formatted_body: html.join('\n'),
    // Intentional mentions: nobody. Reasons can quote a display name such as
    // "@room", which clients would otherwise treat as a room-wide ping.
    'm.mentions': {},
  }
}
