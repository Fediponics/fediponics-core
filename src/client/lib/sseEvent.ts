// Shared parsing for the app's one multiplexed SSE stream (/api/scanner/stream,
// see scanner-sse.ts): every message is a JSON object with a `_type`
// discriminator. Consumers (Dashboard.tsx, FederationTab.tsx's
// IftasSummaryModule) each own their own EventSource — connection lifecycle
// stays per-component since some need multiple event types on one connection
// and others don't — but this centralizes the JSON.parse/shape-check
// boilerplate that was previously copy-pasted at each call site.
export function parseSseEvent(raw: string): Record<string, unknown> | null {
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return null
  }
}

export type IftasPendingCountEvent = Record<string, unknown> & {
  _type: 'iftas_pending_count'
  count: number
}

export function isIftasPendingCountEvent(d: Record<string, unknown> | null): d is IftasPendingCountEvent {
  return !!d && d._type === 'iftas_pending_count' && typeof d.count === 'number'
}
