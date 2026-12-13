import { FormData } from 'undici'
import { SCANNER_MASTODON_TIMEOUT_MS } from './scanner-constants.js'
import { assertAllowedMastodonMutation } from './mastodon-guards.js'
import { instanceFetch } from './ssrf.js'
import type { AdminAccount } from './scanner-types.js'
import { safeHref } from '../shared/safe-href.js'
import { parseLinkNext, isOnInstance } from './mastodon-instance.js'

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
  // Raw response body: most callers just want .status, but e.g. a 422 on
  // POST /admin/domain_blocks carries a structured existing_domain_block in
  // here that's worth recovering rather than just erroring.
  body: string
  constructor(method: string, path: string, status: number, body = '') {
    // An HTML error page says nothing useful — keep it on .body only.
    const detail = /^\s*<(!doctype|html)/i.test(body) ? 'HTML error page' : body
    super(`Mastodon ${method} ${path} → ${status}${detail ? `: ${detail}` : ''}`)
    this.name = 'MastodonHttpError'
    this.status = status
    this.method = method
    this.path = path
    this.body = body
  }
}

// A 2xx response that isn't actually JSON usually means the request got redirected
// to an HTML page instead of the API — e.g. an instance's maintenance/status page
// during planned downtime. Surface that clearly instead of letting `res.json()`
// throw an opaque "Unexpected token '<'" parse error.
function assertJsonContentType(res: { status: number; headers: { get(name: string): string | null } }, method: string, path: string): void {
  const contentType = res.headers.get('content-type')
  // A missing header is tolerated (some servers/mocks omit it for valid JSON) —
  // only reject a content-type that's explicitly present and not JSON.
  if (contentType && !contentType.toLowerCase().includes('json')) {
    throw new MastodonHttpError(method, path, res.status, `expected JSON but got "${contentType}" — instance may be down for maintenance or redirecting away from the API`)
  }
}

// A 403 whose body says the request is "outside the authorized scopes" means the
// token is missing an OAuth scope (e.g. admin:write) — a token-wide config issue,
// not a per-request failure. Callers use this to surface a fix-the-scope warning
// instead of retrying or reporting it as an error.
export function isOutsideScopesError(err: unknown): boolean {
  return err instanceof MastodonHttpError && err.status === 403 && err.message.includes('outside the authorized scopes')
}

// A 422 "E-mail address has already been taken" on an admin account action
// means the target's own users row collides with another (usually a legacy
// mixed-case/whitespace duplicate email predating the instance's
// case-insensitive uniqueness check — Devise re-validates email uniqueness
// on any User save, including an unrelated disable/suspend). It's a
// pre-existing data problem on the target instance, not something our
// request caused or can retry past — callers use this to skip that one
// account without treating it as an unexpected error.
export function isDuplicateEmailError(err: unknown): boolean {
  return err instanceof MastodonHttpError && err.status === 422 && err.body.includes('E-mail address has already been taken')
}

// A 404 "Record not found" on an admin account action means the target
// account row is already gone by the time we act on it — e.g. a moderator
// actioned/deleted it directly on the instance, or the user self-deleted,
// in the window between our lookup and this request. Not a bug on our end
// or anything a retry fixes.
export function isRecordNotFoundError(err: unknown): boolean {
  return err instanceof MastodonHttpError && err.status === 404 && err.body.includes('Record not found')
}

// A bare 403 "Forbidden" on approve/reject: usually the local account has no
// user row, i.e. it's mid-deletion (a reject drops the user first). Confirm by lookup.
export function isAccountWithoutUserError(err: unknown): boolean {
  return err instanceof MastodonHttpError && err.status === 403 && err.body.includes('"error":"Forbidden"')
}

// A 403 "This action is not allowed" is Mastodon's policy refusal — on an
// account action, the target's role outranks the token owner's.
export function isNotPermittedError(err: unknown): boolean {
  return err instanceof MastodonHttpError && err.status === 403 && err.body.includes('This action is not allowed')
}

// A 5xx on a mutation is ambiguous: Mastodon may have committed the change
// and then failed on a later step (e.g. enqueueing the notification).
export function isServerError(err: unknown): boolean {
  return err instanceof MastodonHttpError && err.status >= 500
}

// 502/503/504: the instance (or its proxy) is down or overloaded — not our bug.
export function isInstanceUnavailableError(err: unknown): boolean {
  return err instanceof MastodonHttpError && [502, 503, 504].includes(err.status)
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

const UNREACHABLE_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN',
])

// undici's "fetch failed" carries the socket error as its cause.
export function unreachableCode(err: unknown): string | null {
  const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code
  return err instanceof TypeError && typeof code === 'string' && UNREACHABLE_CODES.has(code) ? code : null
}

// GET-only helper; mutation guard (assertAllowedMastodonMutation) is intentionally not applied here.
export async function mastodonFetch(
  instanceUrl: string,
  accessToken: string,
  path: string
): Promise<{ data: unknown; next: string | null }> {
  const url = path.startsWith('http') ? path : `${instanceUrl}${path}`
  // Reject any URL (including Link-header "next" values) that doesn't belong to this instance
  if (!isOnInstance(url, instanceUrl)) throw new Error(`Refusing off-instance URL: ${url}`)
  let res: Awaited<ReturnType<typeof instanceFetch>>
  try {
    res = await instanceFetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(SCANNER_MASTODON_TIMEOUT_MS),
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw Object.assign(new Error(`Mastodon API timed out after ${SCANNER_MASTODON_TIMEOUT_MS / 1000}s: GET ${path}`), { name: 'TimeoutError' })
    }
    // The instance is down or unreachable: transient like a timeout, not our bug.
    const code = unreachableCode(err)
    if (code) throw Object.assign(new Error(`Could not reach ${new URL(instanceUrl).host} (${code}): GET ${path}`), { name: 'TimeoutError' })
    throw err
  }

  if (res.status === 429) throw new RateLimitError(res.headers.get('x-ratelimit-reset'))
  if (!res.ok) throw new MastodonHttpError('GET', path, res.status)

  captureRateLimits(res.headers, accessToken)
  const next = parseLinkNext(res.headers.get('link'))
  let data: unknown = {}
  if (res.status === 200) {
    assertJsonContentType(res, 'GET', path)
    data = await res.json()
  }
  return { data, next }
}

export async function mastodonRequest(
  instanceUrl: string,
  accessToken: string,
  path: string,
  method = 'GET',
  body?: unknown,
  extraHeaders?: Record<string, string>
): Promise<unknown> {
  assertAllowedMastodonMutation(method, path, body)
  let res: Awaited<ReturnType<typeof instanceFetch>>
  try {
    res = await instanceFetch(`${instanceUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
      signal: AbortSignal.timeout(SCANNER_MASTODON_TIMEOUT_MS),
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw Object.assign(new Error(`Mastodon API timed out after ${SCANNER_MASTODON_TIMEOUT_MS / 1000}s: ${method} ${path}`), { name: 'TimeoutError' })
    }
    const code = unreachableCode(err)
    if (code) throw Object.assign(new Error(`Could not reach ${new URL(instanceUrl).host} (${code}): ${method} ${path}`), { name: 'TimeoutError' })
    throw err
  }

  if (res.status === 429) throw new RateLimitError(res.headers.get('x-ratelimit-reset'))
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new MastodonHttpError(method, path, res.status, text)
  }
  captureRateLimits(res.headers, accessToken)
  if (res.status === 200) {
    assertJsonContentType(res, method, path)
    return res.json()
  }
  return {}
}

// Resolves a single local account by exact (case-insensitive) username
// via the admin search endpoint. Shared by runScanByHandles and the
// webhook signup lookup. Returns null on no match.
//
// Mastodon's `username` filter is a prefix match, newest-first, so
// `limit=1` could return an unrelated newer account with the same prefix
// (e.g. "bob" → "bob2"). Asking for more rows and filtering client-side
// avoids that.
const USERNAME_LOOKUP_LIMIT = 20

export async function resolveAdminAccountByUsername(
  instanceUrl: string, accessToken: string, username: string
): Promise<AdminAccount | null> {
  const { data } = await mastodonFetch(
    instanceUrl, accessToken,
    `/api/v1/admin/accounts?username=${encodeURIComponent(username)}&local=true&limit=${USERNAME_LOOKUP_LIMIT}`
  )
  const arr = Array.isArray(data) ? data as AdminAccount[] : []
  return arr.find((a) => a.username.toLowerCase() === username.toLowerCase()) ?? null
}

// quotedStatusId embeds Mastodon's native quote-post reference (server
// 4.5+; see resolveStatusIdFromUrl). On an unsupported server or a
// disallowing interaction policy, Mastodon silently creates a plain
// status instead — no error — so `quoteAttached` reports whether a
// `quote` object actually came back, letting the caller warn instead of assume.
export async function postStatus(
  instanceUrl: string,
  accessToken: string,
  text: string,
  visibility: 'public' | 'unlisted' | 'private' | 'direct',
  idempotencyKey?: string,
  mediaIds?: string[],
  quotedStatusId?: string,
): Promise<{ id: string; createdAt: number; quoteAttached: boolean | null; url: string | null }> {
  // Mastodon dedupes by Idempotency-Key, so a retried send (e.g. after an
  // ambiguous failure the stale-claim sweep later retracted) returns the
  // original status rather than duplicating. Key is deterministic per
  // (post, account).
  const result = await mastodonRequest(instanceUrl, accessToken, '/api/v1/statuses', 'POST', {
    status: text,
    visibility,
    ...(mediaIds && mediaIds.length > 0 ? { media_ids: mediaIds } : {}),
    ...(quotedStatusId ? { quoted_status_id: quotedStatusId } : {}),
  }, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined) as { id: string; created_at: string; quote?: unknown; url?: string }
  // Rendered as an href client-side, so the http(s) check blocks a
  // misbehaving server from smuggling a javascript: URI via its own API.
  const url = safeHref(result.url)
  return {
    id: result.id,
    createdAt: Math.floor(new Date(result.created_at).getTime() / 1000),
    quoteAttached: quotedStatusId ? Boolean(result.quote) : null,
    url,
  }
}

// Uploads an image to attach to a status. Doesn't poll for processing —
// images are near-instant on every Mastodon implementation we've seen; if
// a media_id isn't ready, the status POST just fails as an ordinary 4xx
// and retries next tick.
export async function uploadMedia(
  instanceUrl: string,
  accessToken: string,
  data: Buffer,
  mimeType: string,
  description: string | null,
): Promise<{ id: string }> {
  assertAllowedMastodonMutation('POST', '/api/v2/media')
  const form = new FormData()
  form.append('file', new Blob([Uint8Array.from(data)], { type: mimeType }), 'image')
  if (description) form.append('description', description)

  let res: Awaited<ReturnType<typeof instanceFetch>>
  try {
    res = await instanceFetch(`${instanceUrl}/api/v2/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: form,
      signal: AbortSignal.timeout(SCANNER_MASTODON_TIMEOUT_MS),
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw Object.assign(new Error(`Mastodon API timed out after ${SCANNER_MASTODON_TIMEOUT_MS / 1000}s: POST /api/v2/media`), { name: 'TimeoutError' })
    }
    const code = unreachableCode(err)
    if (code) throw Object.assign(new Error(`Could not reach ${new URL(instanceUrl).host} (${code}): POST /api/v2/media`), { name: 'TimeoutError' })
    throw err
  }
  if (res.status === 429) throw new RateLimitError(res.headers.get('x-ratelimit-reset'))
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new MastodonHttpError('POST', '/api/v2/media', res.status, errText)
  }
  captureRateLimits(res.headers, accessToken)
  assertJsonContentType(res, 'POST', '/api/v2/media')
  const result = await res.json() as { id: string }
  return { id: result.id }
}

// Resolves a status URL (as pasted by an admin) to a status id for
// postStatus's quotedStatusId. Local URLs embed the numeric id as the
// last path segment; anything else goes through Mastodon's resolving
// search, which federates out to fetch unknown remote statuses. Returns
// null (never throws except on rate limiting) if unresolvable.
export async function resolveStatusIdFromUrl(
  instanceUrl: string,
  accessToken: string,
  statusUrl: string,
): Promise<string | null> {
  try {
    const parsed = new URL(statusUrl)
    if (parsed.origin === new URL(instanceUrl).origin) {
      const segments = parsed.pathname.split('/').filter(Boolean)
      const last = segments[segments.length - 1]
      if (last && /^\d+$/.test(last)) return last
    }
  } catch {
    return null
  }

  const params = new URLSearchParams({ q: statusUrl, resolve: 'true', type: 'statuses', limit: '1' })
  const { data } = await mastodonFetch(instanceUrl, accessToken, `/api/v2/search?${params}`)
  const statuses = (data as { statuses?: Array<{ id: string }> } | undefined)?.statuses
  return statuses?.[0]?.id ?? null
}
