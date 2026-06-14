import type { RenderedMessage } from './types.js'

const COLOR_INT: Record<RenderedMessage['color'], number> = {
  red:    0xdc2626,
  orange: 0xea580c,
  yellow: 0xca8a04,
  blue:   0x2563eb,
  gray:   0x6b7280,
}

// Discord renders markdown in embed titles and field values: `[text](url)` →
// link, `**x**` → bold, `` `x` `` → code, etc. Escape the formatting sentinels
// so a hostile username can't synthesise links or inject style. `allowed_mentions`
// further neutralises `@everyone` / `@here` / `<@id>` mentions at the payload
// level. https://discord.com/developers/docs/resources/channel#allowed-mentions-object
function discordEscape(s: string): string {
  return s.replace(/([\\*_`~|>[\]()])/g, '\\$1')
}

// Discord rejects embeds with title > 256, field name > 256, field value >
// 1024, or total embed > 6000 chars. We trim conservatively per field so a
// pathological reason can never push the request over the wall.
const TITLE_MAX = 256
const FIELD_VALUE_MAX = 1024
function clamp(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + '…'
}

export function buildDiscordPayload(msg: RenderedMessage): Record<string, unknown> {
  const fields: Array<{ name: string; value: string; inline?: boolean }> = []
  if (msg.scoreLine) fields.push({ name: 'Score', value: clamp(discordEscape(msg.scoreLine.replace(/^Score:\s*/, '')), FIELD_VALUE_MAX), inline: true })
  if (msg.thresholdLine) fields.push({ name: 'Thresholds', value: clamp(discordEscape(msg.thresholdLine.replace(/^Thresholds:\s*/, '')), FIELD_VALUE_MAX), inline: true })
  if (msg.beforeStateLine) fields.push({ name: 'Previously', value: clamp(discordEscape(msg.beforeStateLine.replace(/^Previously:\s*/, '')), FIELD_VALUE_MAX), inline: false })
  if (msg.reasons.length > 0) {
    fields.push({ name: 'Reasons', value: clamp(msg.reasons.map(r => `• ${discordEscape(r)}`).join('\n'), FIELD_VALUE_MAX), inline: false })
  }
  fields.push({ name: 'Source', value: clamp(discordEscape(msg.sourceLine.replace(/^Source:\s*/, '')), FIELD_VALUE_MAX), inline: true })

  return {
    embeds: [
      {
        title: clamp(discordEscape(msg.title), TITLE_MAX),
        url: msg.link ?? undefined,
        color: COLOR_INT[msg.color],
        fields,
      },
    ],
    allowed_mentions: { parse: [] },
  }
}
