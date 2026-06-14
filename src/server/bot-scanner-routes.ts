// ─── Audience for this router ────────────────────────────────────────────────
// External, stateless callers (cron jobs, CI, third-party bots) that supply
// a Mastodon admin token per request via the Authorization header. This is
// NOT mounted under /api and does NOT go through the session/CSRF layer —
// the Mastodon admin token itself is the auth. Configuration still lives in
// the session-bound /api/scanner UI; this endpoint only triggers scans.
// ────────────────────────────────────────────────────────────────────────────
import * as Sentry from '@sentry/node'
import { Router, Request, Response } from 'express'
import { getInstanceIdByHostname, getOrCreateScannerConfig, countOrphanTokensForInstance } from './db/index.js'
import { runScan, getScannerState, type RunScanOptions } from './scanner.js'
import { MASTODON_TIMEOUT_MS } from './scanner-constants.js'
import { recordRateLimitFromResponse } from './scanner-mastodon.js'
import { assertPublicHostname, isPrivateHost, SsrfBlockedError } from './ssrf.js'

// Per-instance rate limit: 1 request per minute. Keyed by instance_id resolved
// AFTER token verification — the global IP limiter in index.ts absorbs noise
// from callers without a valid token.
const RATE_LIMIT_WINDOW_MS = 60_000
const RATE_LIMIT_MAP_MAX = 10_000
const lastCallByInstance = new Map<number, number>()

function checkInstanceRateLimit(instanceId: number): number | null {
  const last = lastCallByInstance.get(instanceId)
  if (last && Date.now() - last < RATE_LIMIT_WINDOW_MS) {
    return Math.ceil((RATE_LIMIT_WINDOW_MS - (Date.now() - last)) / 1000)
  }
  return null
}

function noteInstanceCall(instanceId: number): void {
  // Bound memory growth at RATE_LIMIT_MAP_MAX entries. First try a lazy sweep
  // of entries older than 2× the window (their cooldowns long since expired).
  // If that frees nothing — every entry is fresh, which would only happen
  // under pathological traffic across thousands of instances — fall back to
  // dropping the least-recently-touched entry so the cap stays hard.
  if (lastCallByInstance.size >= RATE_LIMIT_MAP_MAX && !lastCallByInstance.has(instanceId)) {
    const cutoff = Date.now() - RATE_LIMIT_WINDOW_MS * 2
    for (const [k, v] of lastCallByInstance) if (v < cutoff) lastCallByInstance.delete(k)
    if (lastCallByInstance.size >= RATE_LIMIT_MAP_MAX) {
      const oldest = lastCallByInstance.keys().next().value
      if (oldest !== undefined) lastCallByInstance.delete(oldest)
    }
  }
  // delete-then-set so updates move the entry to the end of insertion order —
  // Map.keys() iterates in insertion order, so this turns the eviction above
  // into proper LRU (least-recently-touched), not least-recently-INSERTED.
  // Without this, a high-traffic instance inserted first would stay "oldest"
  // forever and be the first to get evicted while colder entries survive.
  lastCallByInstance.delete(instanceId)
  lastCallByInstance.set(instanceId, Date.now())
}

// Test-only exports — vitest clears the map between cases and exercises the
// check/note pair directly. Keeping these out of the default-export router
// surface so they don't leak into production callers.
export const __testing = {
  reset(): void { lastCallByInstance.clear() },
  check: checkInstanceRateLimit,
  note: noteInstanceCall,
}

// Normalises the X-Mastodon-Instance header into the canonical `https://host`
// form we use as a DB key. Rejects http:// and malformed URLs. Returns null
// on invalid input so the caller can emit a 400.
export function normalizeInstanceUrl(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (url.protocol !== 'https:') return null
  if (!url.host) return null
  return `https://${url.host.toLowerCase()}`
}

export type VerifyResult =
  | { ok: true; username: string; scope: string }
  | { ok: false; status: number; error: string }

// Verifies the supplied token against the supplied instance and confirms the
// holder has admin/moderator permissions AND the token grants admin:read.
//   - verify_credentials → 401 means the token itself is invalid
//   - role.permissions === 0 means the user has no admin role on the instance
//   - admin/accounts probe → 403 means the token's OAuth grant lacks admin:read
// All three failures are distinct: a token can be valid (verify ok) yet the
// user lost admin (perms 0), or the user is admin but their token was issued
// without admin:read.
//
// `scope` in the return value is left blank for now — verify_credentials does
// not include the granted scopes in its response, and we don't need the exact
// list until step 3 (welcome-post write:statuses skip), at which point we'll
// either probe /api/v1/statuses or hit /oauth/token/info.
export async function verifyToken(
  instanceUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<VerifyResult> {
  let verifyRes: globalThis.Response
  try {
    verifyRes = await fetchImpl(`${instanceUrl}/api/v1/accounts/verify_credentials`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
    })
  } catch {
    return { ok: false, status: 502, error: 'Failed to reach Mastodon instance' }
  }
  if (verifyRes.status === 401) return { ok: false, status: 401, error: 'Token rejected by Mastodon' }
  if (!verifyRes.ok) return { ok: false, status: 502, error: `Mastodon verify_credentials returned ${verifyRes.status}` }

  const account = (await verifyRes.json()) as { username?: string; role?: { permissions?: string } }
  let perms: bigint
  try { perms = BigInt(account.role?.permissions ?? '0') } catch { perms = 0n }
  if (perms === 0n) return { ok: false, status: 403, error: 'Token holder is not an admin or moderator on this instance' }

  let probeRes: globalThis.Response
  try {
    probeRes = await fetchImpl(`${instanceUrl}/api/v1/admin/accounts?limit=1`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
    })
  } catch {
    return { ok: false, status: 502, error: 'Failed to reach Mastodon admin endpoint' }
  }
  if (probeRes.status === 401 || probeRes.status === 403) {
    return { ok: false, status: 403, error: "Token's OAuth grant does not include admin:read" }
  }
  if (!probeRes.ok) return { ok: false, status: 502, error: `Mastodon admin probe returned ${probeRes.status}` }
  // Seed the per-token rate-limit cache from the freshest verification response
  // so runScan's pre-flight budget check (scanner.ts) has real numbers to work
  // with for BYO tokens — otherwise it can only get them mid-scan, after the
  // first mastodonFetch lands.
  recordRateLimitFromResponse(probeRes, token)

  return { ok: true, username: account.username ?? '', scope: '' }
}

const router = Router()

router.post('/run', async (req: Request, res: Response) => {
  const authHeader = req.header('Authorization') ?? ''
  const match = authHeader.match(/^Bearer\s+(.+)$/)
  const accessToken = match?.[1]?.trim() ?? ''
  if (!accessToken) {
    res.status(400).json({ error: 'Missing or malformed Authorization header (expected: Bearer <token>)' })
    return
  }

  const instanceUrl = normalizeInstanceUrl(req.header('X-Mastodon-Instance'))
  if (!instanceUrl) {
    res.status(400).json({ error: 'Missing or invalid X-Mastodon-Instance header (expected: https URL)' })
    return
  }

  // SSRF guard: never dial private addresses with a caller-supplied URL. Same
  // checks as /auth/login — keeps this endpoint from being a probe for
  // internal services (cloud metadata, link-local, RFC1918, ULA, localhost).
  const instanceHost = new URL(instanceUrl).hostname
  if (isPrivateHost(instanceHost)) {
    res.status(400).json({ error: 'Invalid X-Mastodon-Instance header' })
    return
  }
  try {
    await assertPublicHostname(instanceHost)
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      res.status(400).json({ error: 'Invalid X-Mastodon-Instance header' })
      return
    }
    throw err
  }

  const verify = await verifyToken(instanceUrl, accessToken)
  if (!verify.ok) {
    res.status(verify.status).json({ error: verify.error })
    return
  }

  const hostname = new URL(instanceUrl).host
  const instance = getInstanceIdByHostname(hostname)
  if (!instance) {
    res.status(404).json({ error: 'Instance is not registered in this app. Onboard via the UI first.' })
    return
  }

  const retryAfter = checkInstanceRateLimit(instance.id)
  if (retryAfter !== null) {
    res.set('Retry-After', String(retryAfter))
    res.status(429).json({ error: 'Rate limited. Try again later.', retry_after_seconds: retryAfter })
    return
  }

  const { isScanning } = getScannerState(instance.id)
  if (isScanning) {
    res.status(409).json({ error: 'Scan already in progress for this instance' })
    return
  }

  // Mark the call before kicking off the scan — concurrent callers in the
  // same minute should hit the rate limit regardless of how long the scan
  // takes. (The 409 above only catches strictly-concurrent runs.)
  noteInstanceCall(instance.id)

  const dryRun = (req.body as { dry_run?: unknown })?.dry_run === true
  const options: RunScanOptions = {
    tokenOverride: { access_token: accessToken, scope: verify.scope },
  }

  // Orphan-token check is informational only — never block the scan on it.
  // When ephemeral mode is on, the user expects no stored credentials to
  // linger. Sessions that expire without an explicit logout leave the token
  // row behind; we surface that here so the caller (and their cron) can see
  // the leak the next time they hit the API.
  const orphanWarnings: string[] = []
  const scannerConfig = getOrCreateScannerConfig(instance.id)
  if (scannerConfig.ephemeral_token_mode) {
    const n = countOrphanTokensForInstance(instance.id)
    if (n > 0) {
      orphanWarnings.push(
        `Ephemeral mode is enabled, but ${n} stored token(s) from prior sessions still exist for this instance. ` +
        `Log into the app and use 'Remove stored tokens' on the scanner settings page to clear them.`,
      )
    }
  }

  try {
    const result = await runScan(instance.id, dryRun, options)
    res.json({
      ok: true,
      instance_url: instanceUrl,
      username: verify.username,
      ...result,
      // Always return an array for callers, even when runScan emitted nothing.
      warnings: [...(result.warnings ?? []), ...orphanWarnings],
    })
  } catch (err) {
    // runScan catches its own errors and returns `empty` — anything reaching
    // here is unexpected. Don't echo the error message in case it contains
    // anything sensitive; capture to Sentry explicitly because we handle the
    // response in-place, so the global error handler in index.ts never sees it.
    // Scrub the caller's bearer token from the local log in the unlikely case
    // a downstream error message echoed it — Sentry's beforeSend already
    // handles event request bodies/headers, but plain console output is on us.
    const rawMsg = err instanceof Error ? err.message : String(err)
    const safeMsg = rawMsg.split(accessToken).join('[Filtered]')
    console.error(`[bot-scanner] runScan threw unexpectedly: ${safeMsg}`)
    Sentry.withScope(scope => {
      scope.setTag('instanceId', String(instance.id))
      scope.setTag('source', 'bot-scanner')
      Sentry.captureException(err)
    })
    res.status(500).json({ error: 'Internal error during scan' })
  }
})

export default router
