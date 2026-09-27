import { buildSlackPayload } from './slack.js'
import type { RenderedMessage } from './types.js'

// Zulip's own markdown survives slackEscape: `@**all**` pings a stream and
// `[t](u)` links. Swap `*`, `[`, `]` for look-alikes rather than rely on escaping.
function zulipDefang(s: string): string {
  return s.replace(/\*/g, '∗').replace(/\[/g, '［').replace(/\]/g, '］')
}

function defangMessage(msg: RenderedMessage): RenderedMessage {
  const orNull = (s: string | null) => s == null ? null : zulipDefang(s)
  return {
    ...msg,
    title: zulipDefang(msg.title),
    summary: zulipDefang(msg.summary),
    reasons: msg.reasons.map(zulipDefang),
    scoreLine: orNull(msg.scoreLine),
    thresholdLine: orNull(msg.thresholdLine),
    beforeStateLine: orNull(msg.beforeStateLine),
    sourceLine: zulipDefang(msg.sourceLine),
    // link is app-built and sent as title_link, not markdown.
  }
}

// Sent to Zulip's Slack-compatible /api/v1/external/slack_incoming endpoint.
export function buildZulipPayload(msg: RenderedMessage): Record<string, unknown> {
  return buildSlackPayload(defangMessage(msg))
}
