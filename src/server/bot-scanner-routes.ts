// ─── Audience: external, stateless callers (cron, CI, bots) supplying a
// Mastodon admin token per request via Authorization. Not mounted under
// /api, no session/CSRF — the token is the auth. Config still lives in
// the session-bound /api/scanner UI; this endpoint only triggers scans.
import * as Sentry from '@sentry/node'
import { Router, Request, Response } from 'express'
import { getInstanceIdByHostname, getOrCreateScannerConfig, countOrphanTokensForInstance } from './db/index.js'
import { runScan, getScannerState, type RunScanOptions } from './scanner.js'
import { SCANNER_MASTODON_TIMEOUT_MS } from './scanner-constants.js'
import { recordRateLimitFromResponse } from './scanner-mastodon.js'
import { assertPublicHostname, instanceFetch, isPrivateHost, SsrfBlockedError } from './ssrf.js'
import { getScannerEntitlements } from './entitlements-hooks.js'
import { parseRolePermissions, hasStaffPermissions } from './mastodon-roles.js'
import { normalizeHttpsInstanceUrl } from './instance-lock.js'

// Per-instance rate limit: 1/minute, keyed by instance_id resolved AFTER
// token verification — the global IP limiter absorbs unverified noise.
// One per external route, so each API keeps its own minute.
const RATE_LIMIT_WINDOW_MS = 60_000
const RATE_LIMIT_MAP_MAX = 10_000

export function instanceRateLimit() {
  const lastCallByInstance = new Map<string, number>()
  return {
    // Seconds until this instance may call again, or null.
    check(instanceId: string): number | null {
      const last = lastCallByInstance.get(instanceId)
      if (last && Date.now() - last < RATE_LIMIT_WINDOW_MS) {
        return Math.ceil((RATE_LIMIT_WINDOW_MS - (Date.now() - last)) / 1000)
      }
      return null
    },
    note(instanceId: string): void {
      // Bound memory: lazy-sweep entries older than 2x the window first; if
      // that frees nothing, drop the least-recently-touched entry.
      if (lastCallByInstance.size >= RATE_LIMIT_MAP_MAX && !lastCallByInstance.has(instanceId)) {
        const cutoff = Date.now() - RATE_LIMIT_WINDOW_MS * 2
        for (const [k, v] of lastCallByInstance) if (v < cutoff) lastCallByInstance.delete(k)
        if (lastCallByInstance.size >= RATE_LIMIT_MAP_MAX) {
          const oldest = lastCallByInstance.keys().next().value
          if (oldest !== undefined) lastCallByInstance.delete(oldest)
        }
      }
      // delete-then-set moves the entry to the end of insertion order,
      // turning the eviction above into proper LRU instead of FIFO.
      lastCallByInstance.delete(instanceId)
      lastCallByInstance.set(instanceId, Date.now())
    },
    reset(): void { lastCallByInstance.clear() },
  }
}

const scanRateLimit = instanceRateLimit()
const checkInstanceRateLimit = scanRateLimit.check
const noteInstanceCall = scanRateLimit.note

// Test-only: vitest clears the map between cases and exercises check/note
// directly, kept off the default-export router surface.
export const __testing = scanRateLimit

export type VerifyResult =
  | { ok: true; username: string; scope: string }
  | { ok: false; status: number; error: string }

// Verifies the token and confirms admin/moderator role AND admin:read:
//   - verify_credentials → 401: token itself invalid
//   - role.permissions lacks administrator/manage_users → not staff
//   - admin/accounts probe → 403: grant lacks admin:read
// `scope` is left blank — not needed until a future write:statuses skip.
export async function verifyToken(
  instanceUrl: string,
  token: string,
  fetchImpl: typeof instanceFetch = instanceFetch,
): Promise<VerifyResult> {
  let verifyRes: Awaited<ReturnType<typeof instanceFetch>>
  try {
    verifyRes = await fetchImpl(`${instanceUrl}/api/v1/accounts/verify_credentials`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(SCANNER_MASTODON_TIMEOUT_MS),
    })
  } catch {
    return { ok: false, status: 502, error: 'Failed to reach Mastodon instance' }
  }
  if (verifyRes.status === 401) return { ok: false, status: 401, error: 'Token rejected by Mastodon' }
  if (!verifyRes.ok) return { ok: false, status: 502, error: `Mastodon verify_credentials returned ${verifyRes.status}` }

  const account = (await verifyRes.json()) as { username?: string; role?: { permissions?: unknown } }
  if (!hasStaffPermissions(parseRolePermissions(account))) return { ok: false, status: 403, error: 'Token holder is not an admin or moderator on this instance' }

  let probeRes: Awaited<ReturnType<typeof instanceFetch>>
  try {
    probeRes = await fetchImpl(`${instanceUrl}/api/v1/admin/accounts?limit=1`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(SCANNER_MASTODON_TIMEOUT_MS),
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

export interface ApiCaller {
  accessToken: string
  instanceUrl: string
  instance: { id: string; instance_url: string }
  verify: Extract<VerifyResult, { ok: true }>
}

// The checks every external API route starts with: a bearer token and an
// https instance, neither pointing at a private address, the token held by
// that instance's staff with admin:read, and the instance registered here.
// Sends the error and returns null on failure.
export async function authenticateApiCaller(req: Request, res: Response): Promise<ApiCaller | null> {
  const authHeader = req.header('Authorization') ?? ''
  const match = authHeader.match(/^Bearer\s+(.+)$/)
  const accessToken = match?.[1]?.trim() ?? ''
  if (!accessToken) {
    res.status(400).json({ error: 'Missing or malformed Authorization header (expected: Bearer <token>)' })
    return null
  }

  const instanceUrl = normalizeHttpsInstanceUrl(req.header('X-Mastodon-Instance'))
  if (!instanceUrl) {
    res.status(400).json({ error: 'Missing or invalid X-Mastodon-Instance header (expected: https URL)' })
    return null
  }

  // SSRF guard: never dial private addresses with a caller-supplied URL. Same
  // checks as /auth/login — keeps this endpoint from being a probe for
  // internal services (cloud metadata, link-local, RFC1918, ULA, localhost).
  const instanceHost = new URL(instanceUrl).hostname
  if (isPrivateHost(instanceHost)) {
    res.status(400).json({ error: 'Invalid X-Mastodon-Instance header' })
    return null
  }
  try {
    await assertPublicHostname(instanceHost)
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      res.status(400).json({ error: 'Invalid X-Mastodon-Instance header' })
      return null
    }
    throw err
  }

  const verify = await verifyToken(instanceUrl, accessToken)
  if (!verify.ok) {
    res.status(verify.status).json({ error: verify.error })
    return null
  }

  const hostname = new URL(instanceUrl).host
  const instance = getInstanceIdByHostname(hostname)
  if (!instance) {
    res.status(404).json({ error: 'Instance is not registered in this app. Onboard via the UI first.' })
    return null
  }
  return { accessToken, instanceUrl, instance, verify }
}

router.post('/run', async (req: Request, res: Response) => {
  const caller = await authenticateApiCaller(req, res)
  if (!caller) return
  const { accessToken, instanceUrl, instance, verify } = caller

  // Checked only after the token is verified, so an anonymous caller can't
  // use this to learn which instances have the API disabled.
  if (!getScannerEntitlements(instance.id).externalScanApiEnabled) {
    res.status(402).json({ error: 'Subscription required' })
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
    trigger: 'api',
  }

  // Orphan-token check is informational only — never blocks the scan. In
  // ephemeral mode, a session expiring without logout leaves the token
  // row behind; surfaced here so the caller sees the leak.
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
    // runScan catches its own errors — anything reaching here is
    // unexpected. Don't echo the message (may be sensitive); capture to
    // Sentry explicitly since the global handler never sees it. Scrub the
    // bearer token from the log too, in case it got echoed.
    const scrub = (text: string) => text.split(accessToken).join('[Filtered]')
    const rawMsg = err instanceof Error ? err.message : String(err)
    const safeMsg = scrub(rawMsg)
    console.error(`[bot-scanner] runScan threw unexpectedly: ${safeMsg}`)
    // Sentry's own scrubber can't spot a bare token, so it gets a scrubbed copy.
    const safeErr = new Error(safeMsg)
    if (err instanceof Error) {
      safeErr.name = err.name
      if (err.stack) safeErr.stack = scrub(err.stack)
    }
    Sentry.withScope(scope => {
      scope.setTag('instanceId', String(instance.id))
      scope.setTag('source', 'bot-scanner')
      Sentry.captureException(safeErr)
    })
    res.status(500).json({ error: 'Internal error during scan' })
  }
})

export default router
