import { Router, Request, Response } from 'express'
import type { ActiveSession } from '../db/index.js'
import { recordScannerAction, type RecordScannerActionOptions } from '../db/index.js'
import { getDryRunScore } from '../dry-run-scores.js'
import { isCleared } from '../scanner-reversals.js'
import { getScannerScoringHook } from '../scanner-hooks.js'
import { assertAllowedMastodonMutation, ForbiddenMastodonActionError } from '../mastodon-guards.js'
import { tokenHasScope } from '../../shared/scope.js'
import { instanceFetch } from '../ssrf.js'
import { MASTODON_TIMEOUT_MS, parseLinkNext } from '../mastodon-instance.js'
import { safeMastodonId, InvalidIdError } from '../route-params.js'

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
export class MastodonApiError extends Error {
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
  // quietStatuses: statuses the caller handles as normal, so they aren't logged as errors.
  opts: { query?: Record<string, string>; body?: unknown; quietStatuses?: number[] } = {},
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
    if (!opts.quietStatuses?.includes(res.status)) console.error(`Mastodon API error ${res.status} at ${method} ${path}: ${text}`)
    const detail = extractMastodonErrorDetail(text)
    throw new MastodonApiError(res.status, detail ? `Mastodon API error ${res.status}: ${detail}` : `Mastodon API error ${res.status}`)
  }

  return res
}

async function mastodonGet(session: ActiveSession, path: string, query: Record<string, string> = {}) {
  const res = await mastodonRequest(session, 'GET', path, { query })
  return res.json()
}

export async function mastodonGetPaginated(
  session: ActiveSession, path: string, query: Record<string, string> = {}, opts: { quietStatuses?: number[] } = {},
) {
  const res = await mastodonRequest(session, 'GET', path, { query, ...opts })
  const data = await res.json()
  const next = parseLinkNext(res.headers.get('link'))
  let nextMaxId: string | null = null
  try { nextMaxId = next ? new URL(next).searchParams.get('max_id') : null } catch { /* malformed URL: no next page */ }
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

// A paginated list's query: limit (default 20, capped at 200), max_id, and
// any of `passthrough` the client set.
function pageQuery(req: Request, passthrough: string[] = []): Record<string, string> {
  const query = req.query as Record<string, string>
  const q: Record<string, string> = {
    limit: String(Math.min(Math.max(1, parseInt(query.limit ?? '20', 10) || 20), 200)),
  }
  for (const key of ['max_id', ...passthrough]) {
    if (query[key]) q[key] = query[key]
  }
  return q
}

function forwardRateLimitHeaders(req: Request, res: Response): void {
  const rl = rateLimitStore.get(req.session!.token.id)
  if (!rl) return
  res.setHeader('X-RateLimit-Limit', rl.limit)
  res.setHeader('X-RateLimit-Remaining', rl.remaining)
  res.setHeader('X-RateLimit-Reset', rl.reset)
}

export function handle(fn: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      const data = await fn(req, res)
      forwardRateLimitHeaders(req, res)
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
        forwardRateLimitHeaders(req, res)
        res.status(429).json({ error: 'Rate limited by Mastodon — try again later', reset: err.reset })
        return
      }
      if (err instanceof MastodonApiError) {
        res.status(err.status).json({ error: err.message })
        return
      }
      if (err instanceof InvalidIdError) {
        res.status(400).json({ error: err.message })
        return
      }
      // The raw message can carry internal detail, such as a resolved IP from an SSRF refusal.
      console.error(`[mastodon-proxy] ${req.method} ${req.path} failed:`, err)
      const timedOut = err instanceof Error && err.name === 'TimeoutError'
      res.status(502).json({ error: timedOut ? 'Your Mastodon server took too long to respond' : 'Could not reach your Mastodon server' })
    }
  }
}

// --- Admin Accounts ---
router.get(
  '/admin/accounts',
  handle((req) => {
    const q = pageQuery(req, [
      'local', 'remote', 'active', 'pending', 'disabled', 'silenced', 'suspended',
      'username', 'display_name', 'by_domain', 'email',
    ])
    // Mastodon only accepts a small set of values here; reject anything else
    // so a misspelled query doesn't surface as a 422 from upstream.
    const { order } = req.query as Record<string, string>
    if (order === 'active' || order === 'recent' || order === 'new') q.order = order
    return mastodonGetPaginated(req.session!, '/api/v1/admin/accounts', q)
  })
)

router.get(
  '/admin/accounts/:id',
  handle((req) => mastodonGet(req.session!, `/api/v1/admin/accounts/${safeMastodonId(req.params.id)}`))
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

// The scores of the scan run an action was taken from, for the action log.
// The ref only selects the run; the scores themselves are the server's own copy.
function dryRunDetails(body: unknown, session: ActiveSession, accountId: string): Partial<RecordScannerActionOptions> {
  const ref = (body as { scores_ref?: unknown } | undefined)?.scores_ref
  if (typeof ref !== 'string' || !ref) return {}
  const entry = getDryRunScore(session.instance.id, ref, accountId)
  if (!entry) return {}
  return {
    score: entry.score,
    rawScore: entry.raw_score,
    reasons: entry.reasons,
    ipCountry: entry.ip_country_code,
    dns: entry.dns,
    ipReputation: entry.ip_reputation,
    emailReputation: entry.email_reputation,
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
    const accountId = safeMastodonId(req.params.id)
    const { type, ...rest } = req.body
    // Older clients still send `username`; never trusted or forwarded.
    delete rest.username
    delete rest.from_dry_run
    delete rest.scores_ref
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
        ...dryRunDetails(req.body, session, accountId),
      })
    }
    return result
  })
)

router.post(
  '/admin/accounts/:id/approve',
  handle(async (req) => {
    const session = req.session!
    const accountId = safeMastodonId(req.params.id)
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
      ...dryRunDetails(req.body, session, accountId),
    })
    return result
  })
)

router.post(
  '/admin/accounts/:id/reject',
  handle(async (req) => {
    const session = req.session!
    const accountId = safeMastodonId(req.params.id)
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
      ...dryRunDetails(req.body, session, accountId),
    })
    return result
  })
)

// Lets the scoring hook retract what it stored when the account was actioned,
// once the account Mastodon returned is clear (see scanner-reversals.ts): an
// account still suspended or silenced by anyone stays known bad. The hook
// holds nothing for an account the scanner never actioned.
async function notifyReversed(session: ActiveSession, accountId: string, account: unknown): Promise<void> {
  const state = (account ?? {}) as { suspended?: boolean; silenced?: boolean; disabled?: boolean }
  if (!isCleared({ suspended: state.suspended === true, silenced: state.silenced === true, disabled: state.disabled === true })) return
  await getScannerScoringHook()?.recordReversed?.({
    instanceId: session.instance.id, instanceUrl: session.instance.instance_url, accountIds: [accountId],
  })
}

router.post(
  '/admin/accounts/:id/unsuspend',
  handle(async (req) => {
    const session = req.session!
    const accountId = safeMastodonId(req.params.id)
    const username = await lookupUsername(session, accountId)
    const result = await mastodonPost(session, `/api/v1/admin/accounts/${accountId}/unsuspend`, {})
    await recordScannerAction({
      instanceId: session.instance.id,
      accountId,
      action: 'unsuspended',
      source: 'admin',
      username: username ?? (result as MastodonAccountResult)?.username ?? null,
      score: null,
      actorUsername: session.token.username,
      ...dryRunDetails(req.body, session, accountId),
    })
    await notifyReversed(session, accountId, result)
    return result
  })
)

router.post(
  '/admin/accounts/:id/unsilence',
  handle(async (req) => {
    const session = req.session!
    const accountId = safeMastodonId(req.params.id)
    const username = await lookupUsername(session, accountId)
    const result = await mastodonPost(session, `/api/v1/admin/accounts/${accountId}/unsilence`, {})
    await recordScannerAction({
      instanceId: session.instance.id,
      accountId,
      action: 'unsilenced',
      source: 'admin',
      username: username ?? (result as MastodonAccountResult)?.username ?? null,
      score: null,
      actorUsername: session.token.username,
      ...dryRunDetails(req.body, session, accountId),
    })
    await notifyReversed(session, accountId, result)
    return result
  })
)

// --- Admin Reports ---
router.get(
  '/admin/reports',
  handle((req) => mastodonGetPaginated(req.session!, '/api/v1/admin/reports', pageQuery(req, ['resolved', 'target_account_id'])))
)

router.get(
  '/admin/reports/:id',
  handle((req) => mastodonGet(req.session!, `/api/v1/admin/reports/${safeMastodonId(req.params.id)}`))
)

router.post(
  '/admin/reports/:id/resolve',
  handle((req) => mastodonPost(req.session!, `/api/v1/admin/reports/${safeMastodonId(req.params.id)}/resolve`, {}))
)

router.post(
  '/admin/reports/:id/reopen',
  handle((req) => mastodonPost(req.session!, `/api/v1/admin/reports/${safeMastodonId(req.params.id)}/reopen`, {}))
)

router.put(
  '/admin/reports/:id',
  handle((req) => mastodonPut(req.session!, `/api/v1/admin/reports/${safeMastodonId(req.params.id)}`, req.body))
)

// --- Statuses ---
router.get(
  '/statuses/:id',
  handle((req) => mastodonGet(req.session!, `/api/v1/statuses/${safeMastodonId(req.params.id)}`))
)

router.delete(
  '/statuses/:id',
  handle((req) => mastodonDelete(req.session!, `/api/v1/statuses/${safeMastodonId(req.params.id)}`))
)

// --- Domain Blocks ---
router.get(
  '/admin/domain_blocks',
  handle((req) => mastodonGetPaginated(req.session!, '/api/v1/admin/domain_blocks', pageQuery(req)))
)

router.post(
  '/admin/domain_blocks',
  handle((req) => mastodonPost(req.session!, '/api/v1/admin/domain_blocks', req.body))
)

router.delete(
  '/admin/domain_blocks/:id',
  handle((req) => mastodonDelete(req.session!, `/api/v1/admin/domain_blocks/${safeMastodonId(req.params.id)}`))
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
  handle((req) => mastodonDelete(req.session!, `/api/v1/admin/domain_allows/${safeMastodonId(req.params.id)}`))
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
  handle((req) => mastodonGetPaginated(req.session!, '/api/v1/admin/email_domain_blocks', pageQuery(req)))
)

router.post(
  '/admin/email_domain_blocks',
  handle((req) => mastodonPost(req.session!, '/api/v1/admin/email_domain_blocks', req.body))
)

router.delete(
  '/admin/email_domain_blocks/:id',
  handle((req) => mastodonDelete(req.session!, `/api/v1/admin/email_domain_blocks/${safeMastodonId(req.params.id)}`))
)

// --- IP Blocks ---
router.get(
  '/admin/ip_blocks',
  handle((req) => mastodonGetPaginated(req.session!, '/api/v1/admin/ip_blocks', pageQuery(req)))
)

router.post(
  '/admin/ip_blocks',
  handle((req) => mastodonPost(req.session!, '/api/v1/admin/ip_blocks', req.body))
)

router.delete(
  '/admin/ip_blocks/:id',
  handle((req) => mastodonDelete(req.session!, `/api/v1/admin/ip_blocks/${safeMastodonId(req.params.id)}`))
)

// --- Rate limits ---
router.get('/rate-limits', (req: Request, res: Response) => {
  res.json(rateLimitStore.get(req.session!.token.id) ?? null)
})

export default router
