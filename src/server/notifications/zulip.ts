import { buildSlackPayload } from './slack.js'
import type { RenderedMessage } from './types.js'

// Zulip accepts Slack-compatible incoming webhook payloads via its
// /api/v1/external/slack_incoming integration. We reuse the Slack payload
// builder verbatim; the URL provided by the user encodes the target
// stream/topic and credentials.
export function buildZulipPayload(msg: RenderedMessage): Record<string, unknown> {
  return buildSlackPayload(msg)
}
