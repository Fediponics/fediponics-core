// Shared parsing for the app's one multiplexed SSE stream (/api/scanner/stream,
// see scanner-sse.ts): every message is a JSON object with a `_type`
// discriminator.
export function parseSseEvent(raw: string): Record<string, unknown> | null {
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return null
  }
}
