import { AUTH_REFRESH_EVENT } from './useAuthState.ts'

type RateLimitInfo = { limit: number; remaining: number; reset: string }
const rateLimitListeners = new Set<(info: RateLimitInfo) => void>()

export function onRateLimitUpdate(cb: (info: RateLimitInfo) => void): () => void {
  rateLimitListeners.add(cb)
  return () => rateLimitListeners.delete(cb)
}

function notifyRateLimit(res: Response): void {
  if (!rateLimitListeners.size) return
  const limit = res.headers.get('x-ratelimit-limit')
  const remaining = res.headers.get('x-ratelimit-remaining')
  const reset = res.headers.get('x-ratelimit-reset')
  if (limit && remaining && reset) {
    const info = { limit: parseInt(limit, 10), remaining: parseInt(remaining, 10), reset }
    rateLimitListeners.forEach(cb => cb(info))
  }
}

// A 401 means the session ended: re-check auth (useAuthState runs one at a time).
export function recheckSession(): void {
  window.dispatchEvent(new Event(AUTH_REFRESH_EVENT))
}

export const MASTODON_403 = 'mastodon_403'
export const ELEVATION_REQUIRED = 'elevation_required'

export async function parseApiError(res: Response): Promise<string> {
  const text = await res.text()
  let msg: string
  try {
    const parsed = JSON.parse(text)
    if (parsed?.error === ELEVATION_REQUIRED) return parsed.detail ?? 'This action needs write access. Grant it to continue.'
    msg = parsed?.error ?? text
  } catch {
    // An HTML body is a proxy's error page (e.g. Cloudflare's 502), not a message for the user.
    if (/^\s*</.test(text)) return `The server returned an error (${res.status}). Please try again in a few minutes.`
    msg = text
  }
  if (msg.includes('403')) return MASTODON_403
  return msg
}

// Returns the URL the user should be sent to in order to grant write access
// and then be returned to the current page. Single source of truth for the
// elevation URL — UI components should use this rather than building the URL
// inline so the contract with the server stays in one place.
export function elevationUrl(returnTo: string = window.location.pathname + window.location.search + window.location.hash): string {
  return `/auth/elevate?return_to=${encodeURIComponent(returnTo)}`
}

export function redirectToElevation(returnTo?: string): void {
  window.location.href = elevationUrl(returnTo)
}

export function friendlyApiError(msg: string): string {
  if (msg === MASTODON_403) {
    return 'Access denied: this feature requires Admin role on your Mastodon instance (Moderator is not sufficient). If you are an admin, try signing out and re-authorizing the app.'
  }
  return msg
}

// Extended RequestInit accepted by apiFetch.
//   silent: true — suppress the elevation_required confirm dialog. Use for
//           background/polling writes where a surprise modal would be jarring.
export type ApiFetchInit = RequestInit & { silent?: boolean }

// Tracks which Response objects already had the "grant write access?" prompt
// shown by apiFetch. Callers that catch errors and show their own alerts can
// call wasElevationHandled(res) to skip the redundant fallback dialog.
const elevationHandled = new WeakSet<Response>()
export function wasElevationHandled(res: Response): boolean {
  return elevationHandled.has(res)
}

// Wrapper around fetch that injects the X-Requested-With header on
// state-changing requests. The server requires this header to prevent CSRF.
//
// On a 403 elevation_required response, prompts the user to grant write
// access and redirects to /auth/elevate. The caller still receives the
// Response so it can short-circuit its own error handling. Pass `silent:
// true` to suppress the prompt for background callers (e.g. those that
// already show their own inline scope-error UI).
// A host app can handle its own 403 codes (the `code` field of the body) the
// way elevation_required is handled here. Marks the response as handled.
const forbiddenHandlers = new Map<string, (message: string) => void>()
export function registerForbiddenHandler(code: string, handler: (message: string) => void): void {
  forbiddenHandlers.set(code, handler)
}

export function apiFetch(input: string, init?: ApiFetchInit): Promise<Response> {
  const { silent, ...fetchInit } = init ?? {}
  const method = (fetchInit.method ?? 'GET').toUpperCase()
  let req: Promise<Response>
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
    const headers = new Headers(fetchInit.headers)
    headers.set('X-Requested-With', 'XMLHttpRequest')
    req = fetch(input, { ...fetchInit, headers })
  } else {
    req = fetch(input, fetchInit)
  }
  return req.then(async res => {
    notifyRateLimit(res)
    if (res.status === 401) recheckSession()
    if (!silent && res.status === 403) {
      // Parse the body once and reuse — the caller still gets the original
      // Response with an unread body via the clone-on-read below.
      const parsed = await res.clone().json().catch(() => null) as { error?: string; detail?: string; code?: string } | null
      const handler = parsed?.code ? forbiddenHandlers.get(parsed.code) : undefined
      if (handler) {
        elevationHandled.add(res)
        handler(parsed?.error ?? '')
      }
      if (parsed?.error === ELEVATION_REQUIRED) {
        elevationHandled.add(res)
        const detail = parsed.detail ?? 'This action needs write access to your Mastodon account.'
        if (window.confirm(`${detail}\n\nGrant write access now? You'll be sent to Mastodon to approve, then returned here.`)) {
          redirectToElevation()
        }
      }
    }
    return res
  })
}

// Thrown by apiSend when apiFetch already prompted the user about the error.
export class HandledApiError extends Error {}

// apiFetch that throws the parsed API error on a non-ok response. `json` is
// sent as the JSON request body.
export async function apiSend(input: string, init: ApiFetchInit & { json?: unknown } = {}): Promise<Response> {
  const { json, ...rest } = init
  const res = await apiFetch(input, json === undefined ? rest : {
    ...rest,
    headers: { 'Content-Type': 'application/json', ...(rest.headers as Record<string, string> | undefined) },
    body: JSON.stringify(json),
  })
  if (!res.ok) {
    const msg = await parseApiError(res)
    throw wasElevationHandled(res) ? new HandledApiError(msg) : new Error(msg)
  }
  return res
}

// Alerts a failed request's error; `fallback` covers a non-Error throw.
export function alertApiError(err: unknown, fallback: string): void {
  if (err instanceof HandledApiError) return
  alert(friendlyApiError(err instanceof Error ? err.message : fallback))
}
