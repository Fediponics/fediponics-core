import { Router, Request, Response } from 'express'
import type { ActiveSession } from '../db/index.js'
import { recordScannerAction } from '../db/index.js'
import { isCleared, liftedScannerActions } from '../scanner-reversals.js'
import { getScannerScoringHook } from '../scanner-hooks.js'
import { assertAllowedMastodonMutation, ForbiddenMastodonActionError } from '../mastodon-guards.js'
import { tokenHasScope } from '../../shared/scope.js'
import { instanceFetch } from '../ssrf.js'

interface MastodonAccountResult { username?: string }

class ElevationRequiredError extends Error {
  needed: string
  constructor(needed: string) {
    super('Token lacks required write scope')
    this.needed = needed
  }
}

// Pick the most specific scope a given Mastodon API path requires. Covers
// exactly the write paths mastodon-guards.ts allowlists:
//   /api/v1/statuses[/...]  → write:statuses
//   /api/v1/admin/...       → admin:write
// Returns null for anything else — assertAllowedMastodonMutation already
// rejects unlisted paths, but if a future allowlist addition lands without
// an entry here, the caller throws ForbiddenMastodonActionError to fail
// closed rather than guess a scope.
function neededScopeForPath(path: string): string | null {
  if (path === '/api/v1/statuses' || path.startsWith('/api/v1/statuses/')) return 'write:statuses'
  if (path.startsWith('/api/v1/admin/')) return 'admin:write'
  return null
}

const router = Router()

export const MASTODON_TIMEOUT_MS = 10_000

interface RateLimitInfo {
  limit: number
  remaining: number
  reset: string
}

const RATE_LIMIT_STORE_MAX = 1000
export const rateLimitStore = new Map<string, RateLimitInfo>()

function setRateLimit(tokenId: string, info: RateLimitInfo): void {
  if (rateLimitStore.size >= RATE_LIMIT_STORE_MAX && !rateLimitStore.has(tokenId)) {
    const oldest = rateLimitStore.keys().next().value
    if (oldest !== undefined) rateLimitStore.delete(oldest)
  }
  rateLimitStore.set(tokenId, info)
}

class MastodonRateLimitError extends Error {
  reset: string
  constructor(reset: string) {
    super('Rate limited by Mastodon instance')
    this.reset = reset
  }
}

// Carries Mastodon's own response status through to our client response.
// Without this, every non-ok Mastodon reply — including a plain 403 from a
// moderator-scoped token hitting an admin-only endpoint — collapsed into our
// generic 502 in handle() below. That 502 then got rewritten into a Cloudflare
// edge error page (raw HTML) rather than our JSON body, so instead of a clean
// "you don't have permission" message the UI showed a dumped error page.
class MastodonApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function captureRateLimits(fetchRes: { headers: { get(name: string): string | null } }, tokenId: string): void {
  const limit = fetchRes.headers.get('x-ratelimit-limit')
  const remaining = fetchRes.headers.get('x-ratelimit-remaining')
  const reset = fetchRes.headers.get('x-ratelimit-reset')
  if (limit && remaining && reset) {
    setRateLimit(tokenId, { limit: parseInt(limit, 10), remaining: parseInt(remaining, 10), reset })
  }
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'
type FetchResponse = Awaited<ReturnType<typeof instanceFetch>>

// Mastodon error bodies are typically `{ "error": "Validation failed: Ip has
// already been taken" }`. Pull that out so callers see the real reason
// (e.g. a duplicate IP block) instead of just a bare status code.
function extractMastodonErrorDetail(text: string): string | null {
  try {
    const parsed = JSON.parse(text)
    return typeof parsed?.error === 'string' ? parsed.error : null
  } catch {
    return null
  }
}

async function mastodonRequest(
  session: ActiveSession,
  method: HttpMethod,
  path: string,
  opts: { query?: Record<string, string>; body?: unknown } = {},
): Promise<FetchResponse> {
  if (method !== 'GET') {
    assertAllowedMastodonMutation(method, path, opts.body)
    const needed = neededScopeForPath(path)
    if (needed === null) {
      // Defense-in-depth: assertAllowedMastodonMutation just accepted this
      // path, but our scope map doesn't recognize it — the allowlist gained
      // a path nobody updated here. Fail closed rather than guess.
      throw new ForbiddenMastodonActionError(`No scope mapping for path: ${path}`)
    }
    if (!tokenHasScope(session.token.scope, needed)) {
      throw new ElevationRequiredError(needed)
    }
  }

  const url = new URL(`${session.instance.instance_url}${path}`)
  if (opts.query) {
    Object.entries(opts.query).forEach(([k, v]) => url.searchParams.set(k, v))
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${session.token.access_token}`,
  }
  let body: string | undefined
  if (opts.body !== undefined && (method === 'POST' || method === 'PUT')) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(opts.body)
  }

  const res = await instanceFetch(url.toString(), {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
  })

  captureRateLimits(res, session.token.id)

  if (res.status === 429) {
    throw new MastodonRateLimitError(res.headers.get('x-ratelimit-reset') ?? new Date(Date.now() + 5 * 60 * 1000).toISOString())
  }
  if (!res.ok) {
    const text = await res.text()
    console.error(`Mastodon API error ${res.status} at ${method} ${path}: ${text}`)
    const detail = extractMastodonErrorDetail(text)
    throw new MastodonApiError(res.status, detail ? `Mastodon API error ${res.status}: ${detail}` : `Mastodon API error ${res.status}`)
  }

  return res
}

async function mastodonGet(session: ActiveSession, path: string, query: Record<string, string> = {}) {
  const res = await mastodonRequest(session, 'GET', path, { query })
  return res.json()
}

function parseLinkNextMaxId(linkHeader: string | null): string | null {
  if (!linkHeader) return null
  for (const part of linkHeader.split(',')) {
    const urlMatch = part.match(/<([^>]+)>/)
    const relMatch = part.match(/rel="([^"]+)"/)
    if (urlMatch && relMatch && relMatch[1] === 'next') {
      try {
        return new URL(urlMatch[1]).searchParams.get('max_id')
      } catch { return null }
    }
  }
  return null
}

async function mastodonGetPaginated(session: ActiveSession, path: string, query: Record<string, string> = {}) {
  const res = await mastodonRequest(session, 'GET', path, { query })
  const data = await res.json()
  const nextMaxId = parseLinkNextMaxId(res.headers.get('link'))
  return { data, nextMaxId }
}

async function mastodonPost(session: ActiveSession, path: string, body: unknown) {
  const res = await mastodonRequest(session, 'POST', path, { body })
  return res.status === 200 ? res.json() : {}
}

async function mastodonDelete(session: ActiveSession, path: string) {
  await mastodonRequest(session, 'DELETE', path)
  return {}
}

async function mastodonPut(session: ActiveSession, path: string, body: unknown) {
  const res = await mastodonRequest(session, 'PUT', path, { body })
  return res.json()
}

// IDs are interpolated into the upstream path, so allow only the characters
// real ones use: Mastodon's are numeric, and forks (Akkoma/Pleroma flake
// ids) are alphanumeric. A denylist of separators missed dot segments —
// "/api/v1/statuses/.." is normalised to "/api/v1/" by URL parsing, sending
// the request (with the admin token) somewhere the route never intended.
function safeId(id: string | string[]): string {
  const s = Array.isArray(id) ? id[0] : id
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(s)) throw new Error('Invalid ID')
  return s
}

function handle(fn: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      const data = await fn(req, res)
      const rl = rateLimitStore.get(req.session!.token.id)
      if (rl) {
        res.setHeader('X-RateLimit-Limit', rl.limit)
        res.setHeader('X-RateLimit-Remaining', rl.remaining)
        res.setHeader('X-RateLimit-Reset', rl.reset)
      }
      res.json(data)
    } catch (err) {
      if (err instanceof ElevationRequiredError) {
        res.status(403).json({ error: 'elevation_required', needed: err.needed })
        return
      }
      if (err instanceof ForbiddenMastodonActionError) {
        res.status(403).json({ error: err.message })
        return
      }
      if (err instanceof MastodonRateLimitError) {
        const rl = rateLimitStore.get(req.session!.token.id)
        if (rl) {
          res.setHeader('X-RateLimit-Limit', rl.limit)
          res.setHeader('X-RateLimit-Remaining', rl.remaining)
          res.setHeader('X-RateLimit-Reset', rl.reset)
        }
        res.status(429).json({ error: 'Rate limited by Mastodon — try again later', reset: err.reset })
        return
      }
      if (err instanceof MastodonApiError) {
        res.status(err.status).json({ error: err.message })
        return
      }
      const msg = err instanceof Error ? err.message : 'Unknown error'
      res.status(502).json({ error: msg })
    }
  }
}

// --- Admin Accounts ---
router.get(
  '/admin/accounts',
  handle((req) => {
    const { limit: rawLimit = '20', max_id, local, remote, active, pending, disabled, silenced, suspended, username, display_name, by_domain, email, order } = req.query as Record<string, string>
    const limit = String(Math.min(Math.max(1, parseInt(rawLimit, 10) || 20), 200))
    const q: Record<string, string> = { limit }
    if (max_id) q.max_id = max_id
    if (local) q.local = local
    if (remote) q.remote = remote
    if (active) q.active = active
    if (pending) q.pending = pending
    if (disabled) q.disabled = disabled
    if (silenced) q.silenced = silenced
    if (suspended) q.suspended = suspended
    if (username) q.username = username
    if (display_name) q.display_name = display_name
    if (by_domain) q.by_domain = by_domain
    if (email) q.email = email
    // Mastodon only accepts a small set of values here; reject anything else
    // so a misspelled query doesn't surface as a 422 from upstream.
    if (order === 'active' || order === 'recent' || order === 'new') q.order = order
    return mastodonGetPaginated(req.session!, '/api/v1/admin/accounts', q)
  })
)

router.get(
  '/admin/accounts/:id',
  handle((req) => mastodonGet(req.session!, `/api/v1/admin/accounts/${safeId(req.params.id)}`))
)

// Username for the action log and notifications, from Mastodon rather than
// the (forgeable) request body. Looked up before the mutation: reject clears it.
async function lookupUsername(session: ActiveSession, accountId: string): Promise<string | null> {
  try {
    const account = await mastodonGet(session, `/api/v1/admin/accounts/${accountId}`) as { username?: unknown }
    return typeof account?.username === 'string' ? account.username : null
  } catch {
    return null
  }
}

const ACCOUNT_ACTION_MAP: Record<string, 'suspended' | 'silenced' | 'frozen' | 'sensitized'> = {
  suspend: 'suspended',
  silence: 'silenced',
  disable: 'frozen',
  sensitive: 'sensitized',
}

router.post(
  '/admin/accounts/:id/action',
  handle(async (req) => {
    const session = req.session!
    const accountId = safeId(req.params.id)
    const { type, ...rest } = req.body
    // Older clients still send `username`; never trusted or forwarded.
    delete rest.username
    const dbAction = ACCOUNT_ACTION_MAP[type]
    const username = dbAction ? await lookupUsername(session, accountId) : null
    const result = await mastodonPost(session, `/api/v1/admin/accounts/${accountId}/action`, { type, ...rest })
    if (dbAction) {
      await recordScannerAction({
        instanceId: session.instance.id,
        accountId,
        action: dbAction,
        source: 'admin',
        username: username ?? (result as MastodonAccountResult)?.username ?? null,
        score: null,
        actorUsername: session.token.username,
      })
    }
    return result
  })
)

router.post(
  '/admin/accounts/:id/approve',
  handle(async (req) => {
    const session = req.session!
    const accountId = safeId(req.params.id)
    const username = await lookupUsername(session, accountId)
    const result = await mastodonPost(session, `/api/v1/admin/accounts/${accountId}/approve`, {})
    await recordScannerAction({
      instanceId: session.instance.id,
      accountId,
      action: 'approved',
      source: 'admin',
      username: username ?? (result as MastodonAccountResult)?.username ?? null,
      score: null,
      actorUsername: session.token.username,
    })
    return result
  })
)

router.post(
  '/admin/accounts/:id/reject',
  handle(async (req) => {
    const session = req.session!
    const accountId = safeId(req.params.id)
    const username = await lookupUsername(session, accountId)
    const result = await mastodonPost(session, `/api/v1/admin/accounts/${accountId}/reject`, {})
    await recordScannerAction({
      instanceId: session.instance.id,
      accountId,
      action: 'rejected',
      source: 'admin',
      username: username ?? (result as MastodonAccountResult)?.username ?? null,
      score: null,
      actorUsername: session.token.username,
    })
    return result
  })
)

// Whether the scanner's action on the account no longer stands and the
// account is clear, judged from the account as Mastodon returned it after the
// change (see scanner-reversals.ts). Never fails the request: Mastodon has
// already made the change.
async function undoesScannerAction(session: ActiveSession, accountId: string, account: unknown): Promise<boolean> {
  try {
    const raw = (account ?? {}) as { suspended?: boolean; silenced?: boolean; disabled?: boolean }
    const state = { suspended: raw.suspended === true, silenced: raw.silenced === true, disabled: raw.disabled === true }
    if (!isCleared(state)) return false
    return (await liftedScannerActions(session.instance.id, new Map([[accountId, state]]))).has(accountId)
  } catch (err) {
    console.error(`[mastodon-proxy] could not check the scanner's action on ${accountId}:`, err)
    return false
  }
}

// Lets the scoring hook retract what it stored when the account was actioned.
async function notifyReversed(session: ActiveSession, accountId: string): Promise<void> {
  await getScannerScoringHook()?.recordReversed?.({
    instanceId: session.instance.id, instanceUrl: session.instance.instance_url, accountIds: [accountId],
  })
}

router.post(
  '/admin/accounts/:id/unsuspend',
  handle(async (req) => {
    const session = req.session!
    const accountId = safeId(req.params.id)
    const username = await lookupUsername(session, accountId)
    const result = await mastodonPost(session, `/api/v1/admin/accounts/${accountId}/unsuspend`, {})
    const retract = await undoesScannerAction(session, accountId, result)
    await recordScannerAction({
      instanceId: session.instance.id,
      accountId,
      action: 'unsuspended',
      source: 'admin',
      username: username ?? (result as MastodonAccountResult)?.username ?? null,
      score: null,
      actorUsername: session.token.username,
    })
    if (retract) await notifyReversed(session, accountId)
    return result
  })
)

router.post(
  '/admin/accounts/:id/unsilence',
  handle(async (req) => {
    const session = req.session!
    const accountId = safeId(req.params.id)
    const username = await lookupUsername(session, accountId)
    const result = await mastodonPost(session, `/api/v1/admin/accounts/${accountId}/unsilence`, {})
    const retract = await undoesScannerAction(session, accountId, result)
    await recordScannerAction({
      instanceId: session.instance.id,
      accountId,
      action: 'unsilenced',
      source: 'admin',
      username: username ?? (result as MastodonAccountResult)?.username ?? null,
      score: null,
      actorUsername: session.token.username,
    })
    if (retract) await notifyReversed(session, accountId)
    return result
  })
)

// --- Admin Reports ---
router.get(
  '/admin/reports',
  handle((req) => {
    const { resolved, limit: rawLimit = '20', max_id, target_account_id } = req.query as Record<string, string>
    const limit = String(Math.min(Math.max(1, parseInt(rawLimit, 10) || 20), 200))
    const q: Record<string, string> = { limit }
    if (resolved) q.resolved = resolved
    if (max_id) q.max_id = max_id
    if (target_account_id) q.target_account_id = target_account_id
    return mastodonGetPaginated(req.session!, '/api/v1/admin/reports', q)
  })
)

router.get(
  '/admin/reports/:id',
  handle((req) => mastodonGet(req.session!, `/api/v1/admin/reports/${safeId(req.params.id)}`))
)

router.post(
  '/admin/reports/:id/resolve',
  handle((req) => mastodonPost(req.session!, `/api/v1/admin/reports/${safeId(req.params.id)}/resolve`, {}))
)

router.post(
  '/admin/reports/:id/reopen',
  handle((req) => mastodonPost(req.session!, `/api/v1/admin/reports/${safeId(req.params.id)}/reopen`, {}))
)

router.put(
  '/admin/reports/:id',
  handle((req) => mastodonPut(req.session!, `/api/v1/admin/reports/${safeId(req.params.id)}`, req.body))
)

// --- Statuses ---
router.get(
  '/statuses/:id',
  handle((req) => mastodonGet(req.session!, `/api/v1/statuses/${safeId(req.params.id)}`))
)

router.delete(
  '/statuses/:id',
  handle((req) => mastodonDelete(req.session!, `/api/v1/statuses/${safeId(req.params.id)}`))
)

// --- Domain Blocks ---
router.get(
  '/admin/domain_blocks',
  handle((req) => {
    const { limit: rawLimit = '20', max_id } = req.query as Record<string, string>
    const limit = String(Math.min(Math.max(1, parseInt(rawLimit, 10) || 20), 200))
    const q: Record<string, string> = { limit }
    if (max_id) q.max_id = max_id
    return mastodonGetPaginated(req.session!, '/api/v1/admin/domain_blocks', q)
  })
)

router.post(
  '/admin/domain_blocks',
  handle((req) => mastodonPost(req.session!, '/api/v1/admin/domain_blocks', req.body))
)

router.delete(
  '/admin/domain_blocks/:id',
  handle((req) => mastodonDelete(req.session!, `/api/v1/admin/domain_blocks/${safeId(req.params.id)}`))
)

// --- Domain Allows ---
router.get(
  '/admin/domain_allows',
  handle((req) => mastodonGet(req.session!, '/api/v1/admin/domain_allows'))
)

router.post(
  '/admin/domain_allows',
  handle((req) => mastodonPost(req.session!, '/api/v1/admin/domain_allows', req.body))
)

router.delete(
  '/admin/domain_allows/:id',
  handle((req) => mastodonDelete(req.session!, `/api/v1/admin/domain_allows/${safeId(req.params.id)}`))
)

// --- Instance Info ---
router.get(
  '/v2/instance',
  handle((req) => mastodonGet(req.session!, '/api/v2/instance'))
)

// --- Admin Measures ---
router.post(
  '/admin/measures',
  handle((req) => mastodonPost(req.session!, '/api/v1/admin/measures', req.body))
)

// --- Email Domain Blocks ---
router.get(
  '/admin/email_domain_blocks',
  handle((req) => {
    const { limit: rawLimit = '20', max_id } = req.query as Record<string, string>
    const limit = String(Math.min(Math.max(1, parseInt(rawLimit, 10) || 20), 200))
    const q: Record<string, string> = { limit }
    if (max_id) q.max_id = max_id
    return mastodonGetPaginated(req.session!, '/api/v1/admin/email_domain_blocks', q)
  })
)

router.post(
  '/admin/email_domain_blocks',
  handle((req) => mastodonPost(req.session!, '/api/v1/admin/email_domain_blocks', req.body))
)

router.delete(
  '/admin/email_domain_blocks/:id',
  handle((req) => mastodonDelete(req.session!, `/api/v1/admin/email_domain_blocks/${safeId(req.params.id)}`))
)

// --- IP Blocks ---
router.get(
  '/admin/ip_blocks',
  handle((req) => {
    const { limit: rawLimit = '20', max_id } = req.query as Record<string, string>
    const limit = String(Math.min(Math.max(1, parseInt(rawLimit, 10) || 20), 200))
    const q: Record<string, string> = { limit }
    if (max_id) q.max_id = max_id
    return mastodonGetPaginated(req.session!, '/api/v1/admin/ip_blocks', q)
  })
)

router.post(
  '/admin/ip_blocks',
  handle((req) => mastodonPost(req.session!, '/api/v1/admin/ip_blocks', req.body))
)

router.delete(
  '/admin/ip_blocks/:id',
  handle((req) => mastodonDelete(req.session!, `/api/v1/admin/ip_blocks/${safeId(req.params.id)}`))
)

// --- Rate limits ---
router.get('/rate-limits', (req: Request, res: Response) => {
  res.json(rateLimitStore.get(req.session!.token.id) ?? null)
})

export default router
