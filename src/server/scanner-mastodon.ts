import { MASTODON_TIMEOUT_MS } from './scanner-constants.js'
import { assertAllowedMastodonMutation } from './mastodon-guards.js'
import { instanceFetch } from './ssrf.js'

interface RateLimitInfo { limit: number; remaining: number; reset: string }
const SCANNER_RATE_LIMITS_MAX = 1000
const scannerRateLimits = new Map<string, RateLimitInfo>()

function captureRateLimits(headers: { get(name: string): string | null }, accessToken: string): void {
  const limit = headers.get('x-ratelimit-limit')
  const remaining = headers.get('x-ratelimit-remaining')
  const reset = headers.get('x-ratelimit-reset')
  if (limit && remaining && reset) {
    if (scannerRateLimits.size >= SCANNER_RATE_LIMITS_MAX && !scannerRateLimits.has(accessToken)) {
      const oldest = scannerRateLimits.keys().next().value
      if (oldest !== undefined) scannerRateLimits.delete(oldest)
    }
    scannerRateLimits.set(accessToken, { limit: parseInt(limit, 10), remaining: parseInt(remaining, 10), reset })
  }
}

export function getRateLimitForToken(accessToken: string): RateLimitInfo | null {
  return scannerRateLimits.get(accessToken) ?? null
}

export class RateLimitError extends Error {
  resetAt: Date
  constructor(resetHeader: string | null) {
    super('Rate limited by Mastodon instance')
    this.resetAt = resetHeader ? new Date(resetHeader) : new Date(Date.now() + 5 * 60 * 1000)
  }
}

// Thrown for any non-2xx, non-429 Mastodon response. `.status` lets callers
// branch on the HTTP code without regexing the message — the message format
// is preserved for backwards-compatible substring matching but new code should
// prefer `err instanceof MastodonHttpError && err.status === …`.
export class MastodonHttpError extends Error {
  status: number
  method: string
  path: string
  constructor(method: string, path: string, status: number, body = '') {
    super(`Mastodon ${method} ${path} → ${status}${body ? `: ${body}` : ''}`)
    this.name = 'MastodonHttpError'
    this.status = status
    this.method = method
    this.path = path
  }
}

// Best-effort rate-limit capture from an arbitrary fetch Response. Tolerant of
// mocked responses that omit a real Headers object — verifyToken's tests pass
// stripped objects with no `headers` property.
export function recordRateLimitFromResponse(
  res: { headers?: { get?: (name: string) => string | null } },
  accessToken: string,
): void {
  const get = res.headers?.get?.bind(res.headers)
  if (typeof get !== 'function') return
  captureRateLimits({ get }, accessToken)
}

// GET-only helper; mutation guard (assertAllowedMastodonMutation) is intentionally not applied here.
export async function mastodonFetch(
  instanceUrl: string,
  accessToken: string,
  path: string
): Promise<{ data: unknown; next: string | null }> {
  const url = path.startsWith('http') ? path : `${instanceUrl}${path}`
  // Reject any URL (including Link-header "next" values) that doesn't belong to this instance
  if (!url.startsWith(`${instanceUrl}/`)) throw new Error(`Refusing off-instance URL: ${url}`)
  let res: Awaited<ReturnType<typeof instanceFetch>>
  try {
    res = await instanceFetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw Object.assign(new Error(`Mastodon API timed out after ${MASTODON_TIMEOUT_MS / 1000}s: GET ${path}`), { name: 'TimeoutError' })
    }
    throw err
  }

  if (res.status === 429) throw new RateLimitError(res.headers.get('x-ratelimit-reset'))
  if (!res.ok) throw new MastodonHttpError('GET', path, res.status)

  captureRateLimits(res.headers, accessToken)
  const next = parseLinkNext(res.headers.get('link'))
  const data = res.status === 200 ? await res.json() : {}
  return { data, next }
}

export async function mastodonRequest(
  instanceUrl: string,
  accessToken: string,
  path: string,
  method = 'GET',
  body?: unknown
): Promise<unknown> {
  assertAllowedMastodonMutation(method, path, body)
  let res: Awaited<ReturnType<typeof instanceFetch>>
  try {
    res = await instanceFetch(`${instanceUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw Object.assign(new Error(`Mastodon API timed out after ${MASTODON_TIMEOUT_MS / 1000}s: ${method} ${path}`), { name: 'TimeoutError' })
    }
    throw err
  }

  if (res.status === 429) throw new RateLimitError(res.headers.get('x-ratelimit-reset'))
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new MastodonHttpError(method, path, res.status, text)
  }
  captureRateLimits(res.headers, accessToken)
  if (res.status === 200) return res.json()
  return {}
}

// Fetches admin action logs and returns the IDs of accounts that were manually
// unsuspended or unsilenced — these should not be re-actioned by the scanner.
export async function fetchReversedAccountIds(instanceUrl: string, accessToken: string): Promise<Set<string>> {
  const reversed = new Set<string>()
  try {
    let next: string | null = `${instanceUrl}/api/v1/admin/action_logs?limit=200`
    let pages = 0
    while (next && pages < 3) {
      const { data, next: nextPage } = await mastodonFetch(instanceUrl, accessToken, next)
      const logs = data as Array<{ action: string; target_account?: { id: string } }>
      for (const entry of logs) {
        if ((entry.action === 'unsuspend' || entry.action === 'unsilence') && entry.target_account?.id) {
          reversed.add(entry.target_account.id)
        }
      }
      next = nextPage
      pages++
    }
  } catch (err) {
    if (err instanceof RateLimitError) throw err
    console.error('[scanner] fetchReversedAccountIds failed — reversal protection disabled:', err)
  }
  return reversed
}

export async function postWelcomeStatus(
  instanceUrl: string,
  accessToken: string,
  text: string,
  visibility: 'public' | 'unlisted' | 'private' | 'direct'
): Promise<string> {
  const result = await mastodonRequest(instanceUrl, accessToken, '/api/v1/statuses', 'POST', {
    status: text,
    visibility,
  }) as { id: string }
  return result.id
}

export async function fetchStatusReplies(
  instanceUrl: string,
  accessToken: string,
  statusId: string
): Promise<Array<{ id: string; account: { id: string }; created_at: string }>> {
  const { data } = await mastodonFetch(instanceUrl, accessToken, `/api/v1/statuses/${statusId}/context`)
  return (data as { descendants: Array<{ id: string; account: { id: string }; created_at: string }> }).descendants
}

export type InteractionNotification = { id: string; type: 'favourite' | 'reblog'; created_at: string; account: { id: string }; status?: { id: string } }

// Forward-paginates from `minId` using Mastodon's min_id cursor: each page
// returns the immediately-newer-than-cursor batch (oldest-of-the-newer first),
// and we advance the cursor to the highest id we just saw. This guarantees
// monotonic progress — if we hit the page cap on a busy instance, the next
// scan resumes exactly where this one stopped instead of jumping to "newest"
// and silently dropping the older slice (the bug with since_id).
//
// Returns latestId for the caller to persist as the new watermark.
export async function fetchInteractionNotifications(
  instanceUrl: string,
  accessToken: string,
  minId: string | null
): Promise<{ notifications: InteractionNotification[]; latestId: string | null }> {
  // First-time bootstrap: pull a single notif so we have an anchor and don't
  // backfill the entire history on every fresh install.
  if (minId === null) {
    const params = new URLSearchParams({ limit: '1' })
    params.append('types[]', 'favourite')
    params.append('types[]', 'reblog')
    params.append('supported_types[]', 'favourite')
    params.append('supported_types[]', 'reblog')
    const { data } = await mastodonFetch(instanceUrl, accessToken, `${instanceUrl}/api/v1/notifications?${params}`)
    const page = data as InteractionNotification[]
    return { notifications: [], latestId: page[0]?.id ?? null }
  }

  const out: InteractionNotification[] = []
  // 5 pages × 40 = 200/scan. A hard cap, but data isn't lost when we hit it —
  // we just resume at `cursor` next scan and keep draining forward.
  const maxPages = 5
  let cursor = minId
  for (let i = 0; i < maxPages; i++) {
    const params = new URLSearchParams({ limit: '40', min_id: cursor })
    params.append('types[]', 'favourite')
    params.append('types[]', 'reblog')
    params.append('supported_types[]', 'favourite')
    params.append('supported_types[]', 'reblog')
    const { data } = await mastodonFetch(instanceUrl, accessToken, `${instanceUrl}/api/v1/notifications?${params}`)
    const page = data as InteractionNotification[]
    if (page.length === 0) break
    out.push(...page)
    // Advance cursor to the highest id in this page — Mastodon's response may
    // be in either order, so don't assume position-0 is the largest. Compare
    // as BigInt because lexicographic string compare breaks when ids differ
    // in length (e.g. pre-snowflake ids on older instances).
    let pageMax = page[0].id
    for (const n of page) if (BigInt(n.id) > BigInt(pageMax)) pageMax = n.id
    cursor = pageMax
    if (page.length < 40) break
  }
  return { notifications: out, latestId: cursor }
}

// Parse the "next" URL from a Link header value
export function parseLinkNext(link: string | null): string | null {
  if (!link) return null
  for (const part of link.split(',')) {
    const m = part.match(/<([^>]+)>;\s*rel="next"/)
    if (m) return m[1]
  }
  return null
}
