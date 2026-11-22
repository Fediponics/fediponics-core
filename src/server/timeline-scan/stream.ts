import { instanceFetch, ALLOW_TEST_INSTANCES } from '../ssrf.js'
import { MASTODON_TIMEOUT_MS } from '../mastodon-instance.js'
import type { ScanScope } from '../../shared/timeline-scan-rules.js'

export interface SseEvent { event: string; data: string }

// Parses a text/event-stream body. Comment lines (Mastodon's ":thump"
// heartbeat) are skipped but still count as activity via onActivity.
export async function* readSse(body: AsyncIterable<Uint8Array>, onActivity: () => void = () => {}): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder()
  let buffer = ''
  let event = 'message'
  let data: string[] = []
  for await (const chunk of body) {
    onActivity()
    buffer += decoder.decode(chunk, { stream: true })
    let nl: number
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).replace(/\r$/, '')
      buffer = buffer.slice(nl + 1)
      if (line === '') {
        if (data.length > 0) yield { event, data: data.join('\n') }
        event = 'message'
        data = []
      } else if (line.startsWith(':')) {
        continue
      } else {
        const colon = line.indexOf(':')
        const field = colon === -1 ? line : line.slice(0, colon)
        const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
        if (field === 'event') event = value
        else if (field === 'data') data.push(value)
      }
    }
  }
}

export class StreamHttpError extends Error {
  constructor(readonly status: number) {
    super(`Streaming server answered HTTP ${status}`)
    this.name = 'StreamHttpError'
  }
}

const isTestInstance = (url: string) => ALLOW_TEST_INSTANCES.some((base) => url === base || url.startsWith(`${base}/`))

// The streaming server can live on another host. Rails redirects
// /api/v1/streaming there, but fetch drops the Authorization header on a
// cross-host redirect, so ask the instance where it is instead.
export async function streamingBaseUrl(instanceUrl: string): Promise<string> {
  try {
    const res = await instanceFetch(`${instanceUrl}/api/v2/instance`, { signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS) })
    if (res.ok) {
      const body = await res.json() as { configuration?: { urls?: { streaming?: unknown } } }
      const streaming = body.configuration?.urls?.streaming
      if (typeof streaming === 'string') {
        const url = new URL(streaming.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:'))
        const base = url.origin
        if (url.protocol === 'https:' || isTestInstance(base)) return base
      }
    }
  } catch { /* fall back to the instance's own host */ }
  return instanceUrl
}

const STREAM_PATH: Record<ScanScope, string> = {
  remote: '/api/v1/streaming/public/remote',
  local: '/api/v1/streaming/public/local',
  all: '/api/v1/streaming/public',
}

// Opens the public stream for `scope`. The caller aborts `signal` to close it.
export async function openPublicStream(
  baseUrl: string, accessToken: string, scope: ScanScope, signal: AbortSignal,
): Promise<AsyncIterable<Uint8Array>> {
  const res = await instanceFetch(`${baseUrl}${STREAM_PATH[scope]}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'text/event-stream' },
    signal,
  })
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => {})
    throw new StreamHttpError(res.status)
  }
  return res.body as AsyncIterable<Uint8Array>
}
