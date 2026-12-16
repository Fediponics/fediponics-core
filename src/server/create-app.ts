import crypto from 'crypto'
import express, { Request, Response, NextFunction, Router, RequestHandler } from 'express'
import path from 'path'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import { PUBLIC_PAGE_FETCH_LIMIT } from './public-fetch-limit.js'
import { createAuthRouter, getSessionIdFromRequest, type AuthHooks } from './auth.js'
import { upgradeLegacySessionCookie } from './session-cookie.js'
import mastodonProxyRouter from './api/mastodon-proxy.js'
import appUsersRouter from './api/app-users.js'
import { createAppAdminRouter } from './api/app-admin.js'
import scannerRouter from './scanner-routes.js'
import notificationRouter from './notification-routes.js'
import warningPresetRouter from './warning-preset-routes.js'
import onboardingRouter from './onboarding-routes.js'
import botScannerRouter from './bot-scanner-routes.js'
import onboardingApiRouter from './onboarding-api-routes.js'
import webhookConfigRouter from './webhook-routes.js'
import tokenStorageRouter from './token-storage-routes.js'
import { timelineScanRouter } from './timeline-scan-routes.js'
import { overviewRouter } from './overview-routes.js'
import { timelineScanInUse, timelineScanRunnable } from './timeline-scan/runnable.js'
import { TimelineScanSupervisor } from './timeline-scan/supervisor.js'
import {
  getSessionById,
  deadSessionReason,
  hashSessionId,
  getOrCreateScannerConfig,
  approvedByScanner,
  getInstanceByWebhookParam,
  getInstanceIdByHostname,
  getInstanceSetting,
  getOnboardingConfig,
  getPublicScannerProfile,
  getAllEnabledScannerInstanceIds,
  getAllInstanceUrls,
  migrateEncryptAtRest,
  reencryptWithCurrentKey,
  verifyEncryptionKeyAgainstExistingData,
  recordWebhookDelivery,
  hasScannerActionForAccount,
  hasEnabledChannelSubscribedTo,
} from './db/index.js'
import type { ActiveSession } from './db/index.js'
import { getAppRole } from './auth-roles.js'
import { safeEqual } from './safe-equal.js'
import { startScanner, stopScanner, runScan, runScanByHandles, isScannerGloballyDisabled } from './scanner.js'
import { startOnboardingTick, enqueueOnboardingSignupFromWebhook } from './onboarding-scanner.js'
import { startStaffReverifyTick } from './staff-reverify.js'
import { startRetentionSweep, type RetentionTask } from './retention-sweep.js'
import { escapeHtml } from '../shared/escape-html.js'
import { notify } from './notifications/index.js'
import { initEncryption } from './encryption.js'
import { loadDisposableDomains, loadDisposableAltDomains } from './scanner-constants.js'
import { startEventLoopMonitoring } from './process-health.js'
import { getLockedDomain, normalizeDomain } from './instance-lock.js'
import { getScannerEntitlements } from './entitlements-hooks.js'
import db from './db/client.js'

// Preserves the raw request body alongside express.json()'s parsed
// req.body, so a handler mounted after the parser can still verify an
// HMAC signature over the original bytes.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      rawBody?: Buffer
    }
  }
}

// How long to hold an 'account_registered' notification, giving a
// scanner run triggered by the same webhook a chance to act first — if it
// does, scanner_action already covers it and the signup one is skipped.
const NEW_ACCOUNT_NOTIFY_DELAY_MS = Number(process.env.NEW_ACCOUNT_NOTIFY_DELAY_MS ?? 8000)

// Injection surface for the SaaS layer. With no hooks, createCoreApp
// produces a complete standalone OSS server.
export interface CoreAppHooks {
  // Extra routers mounted under /api, after the session-injection
  // middleware (so req.session is available).
  apiRouters?: Router[]
  // Extra routers mounted under /auth (SaaS-only endpoints).
  authRouters?: Router[]
  // Top-level mounts applied BEFORE the CSRF guard and /api session
  // middleware — only for endpoints that authenticate themselves.
  preAuthMounts?: { path: string; handler: RequestHandler }[]
  // Extra origins the CSP lets the client embed in an <iframe>.
  frameSrc?: string[]
  // Invoked when an async webhook-triggered scan fails.
  onWebhookError?: (err: unknown, instanceId: string) => void
  // Invoked in the /api session middleware with the resolved session.
  onSession?: (session: NonNullable<Request['session']>) => void
  // Invoked once per /api request after session resolution. Return false
  // to stop the request (the hook sends its own response) — used by SaaS
  // to gate on subscription status.
  apiGate?: (req: Request, res: Response) => boolean | Promise<boolean>
  // Attach an error handler before the built-in JSON 500 handler.
  setupErrorHandler?: (app: express.Express) => void
  // Merges extra fields into GET /auth/status (e.g. linked_instances).
  authStatusExtra?: (session: ActiveSession) => Record<string, unknown>
  onLoginToken?: AuthHooks['onLoginToken']
  onSignedIn?: AuthHooks['onSignedIn']
  validateSignup?: AuthHooks['validateSignup']
  onDeleteInstance?: AuthHooks['onDeleteInstance']
  onInstanceDeleted?: AuthHooks['onInstanceDeleted']
  onNewInstanceLinked?: AuthHooks['onNewInstanceLinked']
  // SaaS mode: allow any Mastodon instance to sign in. Omitted = locked
  // to process.env.INSTANCE_DOMAIN.
  multiTenant?: AuthHooks['multiTenant']
  actsForCustomer?: AuthHooks['actsForCustomer']
  onStaffRoleLost?: AuthHooks['onStaffRoleLost']
  rejectInstance?: AuthHooks['rejectInstance']
  // Extra signup modes PUT /api/app/settings accepts (e.g. 'invite_only').
  extraSignupModes?: string[]
}

export interface CoreAppOptions {
  // Enable express-rate-limit middleware. Disabled by the integration test
  // harness, which fires many requests from one IP and would otherwise trip
  // the limiters; on in production.
  rateLimiting?: boolean
}

// The 500 page's inline CSS, allowed by hash since style-src forbids 'unsafe-inline'.
const ERROR_PAGE_CSS = `
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 48px; max-width: 480px; width: 100%; text-align: center; }
    h1 { font-size: 64px; font-weight: 700; color: #6366f1; margin-bottom: 8px; }
    h2 { font-size: 20px; font-weight: 600; margin-bottom: 12px; }
    p { color: #94a3b8; line-height: 1.6; margin-bottom: 24px; }
    a { display: inline-block; background: #6366f1; color: #fff; padding: 10px 24px; border-radius: 8px; text-decoration: none; font-weight: 500; }
    a:hover { background: #4f46e5; }
    .meta { font-size: 12px; color: #475569; margin-top: 16px; margin-bottom: 0; }
    pre { text-align: left; background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 16px; font-size: 12px; color: #94a3b8; overflow: auto; margin-top: 24px; white-space: pre-wrap; word-break: break-all; }
  `
const ERROR_PAGE_CSS_HASH = `'sha256-${crypto.createHash('sha256').update(ERROR_PAGE_CSS).digest('base64')}'`

// Not a real secret — used so the webhook signature check below always
// performs a genuine HMAC computation even with no per-instance secret.
const WEBHOOK_DUMMY_HMAC_KEY = crypto.randomBytes(32).toString('hex')

// Set once per process start. Exposed via /health so the client can detect a
// deploy (the process restarting) and prompt a refresh, even without a
// package.json version bump.
const BOOTED_AT = new Date().toISOString()

export function createCoreApp(hooks: CoreAppHooks = {}, options: CoreAppOptions = {}): express.Express {
  const { rateLimiting = true } = options
  const passthrough: RequestHandler = (_req, _res, next) => next()
  // When rate limiting is disabled (tests) each limiter is a no-op, so
  // middleware ORDER is still exercised without the request-count caps.
  const limiter = (opts: Parameters<typeof rateLimit>[0]): RequestHandler =>
    rateLimiting ? rateLimit(opts) : passthrough

  const app = express()
  // Trust the first proxy in front of the app (nginx/caddy) so rate
  // limiting uses the real client IP from X-Forwarded-For. Defaults to
  // trusting a proxy only in production — dev/test have no real proxy in
  // front, so trusting an unvetted X-Forwarded-For there would let any
  // client spoof its own rate-limit key. Override explicitly with TRUST_PROXY.
  const trustProxyDefault = process.env.NODE_ENV === 'production' ? '1' : 'false'
  const trustProxy = process.env.TRUST_PROXY ?? trustProxyDefault
  if (trustProxy !== 'false') app.set('trust proxy', isNaN(Number(trustProxy)) ? trustProxy : Number(trustProxy))
  app.use(helmet({ contentSecurityPolicy: { directives: {
    ...helmet.contentSecurityPolicy.getDefaultDirectives(),
    'img-src': ["'self'", 'data:', 'https:'],
    'style-src': ["'self'", ERROR_PAGE_CSS_HASH],
    ...(hooks.frameSrc?.length ? { 'frame-src': ["'self'", ...hooks.frameSrc] } : {}),
  } } }))
  // Helmet doesn't ship a Permissions-Policy default (removed upstream for
  // lack of a stable standard) — none of these browser features are used.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()')
    next()
  })
  app.use(upgradeLegacySessionCookie)

  // Webhook receiver, mounted before json() and CSRF middleware; uses raw
  // body for HMAC verification. A single Mastodon-side subscription (one
  // URL, one secret) feeds two independent consumers below (bot scanner,
  // onboarding), each gated on its own feature's `enabled` flag; the
  // secret itself is instance-wide, not owned by either feature (see
  // webhook-routes.ts / db/instances.ts).
  app.post('/webhooks/:instanceId', express.raw({ type: '*/*', limit: '100kb' }), async (req: Request, res: Response) => {
    // :instanceId is the UUID for current registrations, but servers that
    // registered before the id swap still POST the old numeric id;
    // getInstanceByWebhookParam resolves either form.
    const instance = getInstanceByWebhookParam(req.params.instanceId as string)
    // Always run this lookup, even for a nonexistent instance — short-
    // circuiting would let a caller enumerate real IDs by the missing
    // round-trip (same enumeration concern the HMAC dummy-key addresses
    // for signature timing).
    const webhookSecret = getInstanceSetting(instance?.instance_url ?? '', 'webhook_secret')
    const signature = req.headers['x-hub-signature'] as string | undefined

    // Always run a real HMAC, with a dummy key when there's no genuine
    // secret, so a nonexistent/unconfigured instance responds no faster
    // than a wrong signature — otherwise status codes leak which
    // instances have a webhook configured.
    const expected = 'sha256=' + crypto.createHmac('sha256', webhookSecret ?? WEBHOOK_DUMMY_HMAC_KEY)
      .update(req.body as Buffer)
      .digest('hex')

    const signatureMatches = signature != null && safeEqual(signature, expected)
    if (!instance || !webhookSecret || !signatureMatches) {
      // Respond before touching the DB, or a real instanceId would
      // measurably lag the identical-looking 404 for a made-up one,
      // reopening the timing side-channel closed above.
      res.status(404).end()
      // Recorded for any known instance, even rejected — the only place
      // an admin sees Mastodon called at all, since a mismatch gets the
      // same 404 Mastodon treats as "delivered, don't retry." UUID only:
      // guessable legacy ids would let anyone flush the capped log.
      if (instance && instance.id === req.params.instanceId) {
        await recordWebhookDelivery(instance.id, {
          event: null,
          username: null,
          signaturePresent: Boolean(signature),
          signatureValid: signatureMatches,
          outcome: !webhookSecret ? 'no_secret_configured' : !signature ? 'missing_signature' : 'bad_signature',
        })
      }
      return
    }

    // Past the guard, instance is known; use its UUID downstream.
    const instanceId = instance.id
    const viaLegacyId = instanceId !== req.params.instanceId
    let payload: { event?: string; object?: { id?: string; username?: string; created_at?: string } }
    try {
      payload = JSON.parse((req.body as Buffer).toString()) as typeof payload
    } catch {
      res.status(400).end()
      await recordWebhookDelivery(instanceId, {
        event: null, username: null, signaturePresent: true, signatureValid: true, outcome: 'invalid_json', viaLegacyId,
      })
      return
    }
    // A just-approved account is rescanned at once: with approve/reject on, the
    // ladder only applies after approval, and the account may score higher by
    // now. Otherwise (and on open sign-ups, which fire this for every sign-up)
    // account.created already scanned it. Our own approve was just scored.
    const approvedUsername = payload.event === 'account.approved' ? payload.object?.username : undefined
    let rescanApproved = false
    if (approvedUsername) {
      const config = getOrCreateScannerConfig(instanceId)
      const accountId = payload.object?.id
      if (isScannerGloballyDisabled()) {
        console.log(`[webhook:${instanceId}] account.approved — scan skipped (globally disabled)`)
      } else {
        rescanApproved = config.enabled && (config.reject_enabled || config.approve_enabled)
          && getScannerEntitlements(instanceId).webhookScanningEnabled
          && !(accountId && await approvedByScanner(instanceId, accountId))
      }
    }
    await recordWebhookDelivery(instanceId, {
      event: payload.event ?? null,
      username: payload.object?.username ?? null,
      signaturePresent: true,
      signatureValid: true,
      outcome: payload.event === 'account.created' || rescanApproved ? 'processed' : 'ignored_event',
      viaLegacyId,
    })
    if (rescanApproved && approvedUsername) {
      console.log(`[webhook:${instanceId}] account.approved — scanning @${approvedUsername}`)
      runScanByHandles(instanceId, [approvedUsername], false, { trigger: 'webhook' }).catch(err => {
        console.error(`[webhook:${instanceId}] runScanByHandles failed:`, err)
        hooks.onWebhookError?.(err, instanceId)
      })
    }
    if (payload.event === 'account.created') {
      // Resolved on first use, so deliveries that act on nothing skip the lookup.
      let resolved: ReturnType<typeof getScannerEntitlements> | undefined
      const entitlements = () => (resolved ??= getScannerEntitlements(instanceId))
      // Independent of the scanner: 'account_registered' subscribers want
      // every signup. Skip entirely when nothing's subscribed — the
      // common case, since channels default to scanner_action only.
      if (payload.object?.id && entitlements().notificationsEnabled
          && await hasEnabledChannelSubscribedTo(instanceId, 'account_registered')) {
        const accountId = payload.object.id
        const username = payload.object?.username ?? null
        // Held for a beat first — if the scanner acts within that window,
        // a both-subscribed channel gets the more informative
        // scanner_action instead. Reduces the common case, doesn't
        // guarantee it: a slow scan can still produce both messages.
        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- the body catches its own errors
        setTimeout(async () => {
          try {
            const event = {
              kind: 'account_registered' as const,
              instanceId,
              instanceUrl: instance.instance_url,
              accountId,
              username,
            }
            if (await hasScannerActionForAccount(instanceId, accountId)) {
              void notify(event, channel => !channel.events.includes('scanner_action'))
            } else {
              void notify(event)
            }
          } catch (err) {
            console.error(`[webhook:${instanceId}] account_registered notify check failed:`, err)
          }
        }, NEW_ACCOUNT_NOTIFY_DELAY_MS).unref()
      }

      const scannerConfig = getOrCreateScannerConfig(instanceId)
      if (isScannerGloballyDisabled()) {
        console.log(`[webhook:${instanceId}] account.created — scan skipped (globally disabled)`)
      } else if (scannerConfig.enabled && entitlements().webhookScanningEnabled) {
        const username = payload.object?.username
        if (username) {
          console.log(`[webhook:${instanceId}] account.created — scanning @${username}`)
          runScanByHandles(instanceId, [username], false, { trigger: 'webhook' }).catch(err => {
            console.error(`[webhook:${instanceId}] runScanByHandles failed:`, err)
            hooks.onWebhookError?.(err, instanceId)
          })
        } else {
          console.log(`[webhook:${instanceId}] account.created — no username in payload, triggering full scan`)
          runScan(instanceId, false, { trigger: 'webhook' }).catch(err => {
            console.error(`[webhook:${instanceId}] runScan failed:`, err)
            hooks.onWebhookError?.(err, instanceId)
          })
        }
      }

      if (isScannerGloballyDisabled()) {
        console.log(`[webhook:${instanceId}] account.created — onboarding enqueue skipped (globally disabled)`)
      } else if ((await getOnboardingConfig(instanceId)).enabled && entitlements().onboardingEnabled) {
        enqueueOnboardingSignupFromWebhook(instanceId, payload.object).catch(err => {
          console.error(`[webhook:${instanceId}] enqueueOnboardingSignupFromWebhook failed:`, err)
          hooks.onWebhookError?.(err, instanceId)
        })
      }
    }

    res.status(200).end()
  })

  app.use(express.json({ limit: '50kb', verify: (req: Request, _res: Response, buf: Buffer) => { req.rawBody = buf } }))

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', startedAt: BOOTED_AT })
  })

  app.get('/ready', (_req: Request, res: Response) => {
    try {
      db.prepare('SELECT 1').get()
      res.json({ status: 'ok', db: 'ok' })
    } catch {
      res.status(503).json({ status: 'error', db: 'error' })
    }
  })

  const authLimiter = limiter({
    windowMs: 15 * 60 * 1000,
    // Applies to /auth/login AND /auth/callback, so each OAuth round
    // trip consumes 2. Default 30 = ~15 logins/15 min per IP.
    // Env-tunable so the e2e suite (~20 logins from one IP) can raise it.
    max: Number(process.env.AUTH_RATE_LIMIT_MAX ?? 30),
    standardHeaders: true,
    legacyHeaders: false,
  })
  const signupModeLimiter = limiter({
    ...PUBLIC_PAGE_FETCH_LIMIT,
    standardHeaders: true,
    legacyHeaders: false,
  })
  const scannerProfileLimiter = limiter({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
  })
  // Stateless bot-scanner endpoint: cheap IP-based limit absorbs
  // unverified noise; a stricter per-instance 1/min runs after token
  // verification.
  const botScannerIpLimiter = limiter({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
  })
  const onboardingApiIpLimiter = limiter({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
  })
  app.use('/auth/login', authLimiter)
  app.use('/auth/callback', authLimiter)
  app.use('/auth/switch', authLimiter)
  app.use('/auth/link', authLimiter)
  app.use('/auth/signup-mode', signupModeLimiter)

  for (const m of hooks.preAuthMounts ?? []) app.use(m.path, m.handler)

  // Scanner profile — requires any valid session (GET only, no CSRF needed)
  app.get('/public/scanner/:hostname', scannerProfileLimiter, async (req: Request, res: Response) => {
    const sessionId = getSessionIdFromRequest(req)
    if (!sessionId || !(await getSessionById(sessionId))) { res.status(401).json({ error: 'Not authenticated' }); return }
    const hostname = req.params.hostname as string
    const instance = getInstanceIdByHostname(hostname)
    if (!instance) { res.status(404).json({ error: 'Not found' }); return }
    const profile = getPublicScannerProfile(instance.id, instance.instance_url)
    if (!profile) { res.status(404).json({ error: 'Not found' }); return }
    res.json(profile)
  })

  // External bot-scanner trigger — auth is the supplied Mastodon admin token,
  // not a session cookie. Mounted before the CSRF middleware (callers won't
  // send x-requested-with) and before the /api session injection.
  app.use('/bot-scanner', botScannerIpLimiter, botScannerRouter)
  // Ephemeral mode's welcome-post trigger: same auth and limits as /bot-scanner,
  // with its own IP counter. Only this path, so the /onboarding page isn't limited.
  app.use('/onboarding/send', onboardingApiIpLimiter, onboardingApiRouter)

  // CSRF protection: require a custom header on all state-changing requests.
  // Simple HTML forms cannot set this header cross-origin, stopping CSRF attacks.
  // Works alongside SameSite=Lax cookies for defence in depth.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
      if (!req.headers['x-requested-with']) {
        res.status(403).json({ error: 'Forbidden' })
        return
      }
    }
    next()
  })
  // Logged when a dead cookie's reason changes; only 'gone' is final, so only it skips the lookup.
  const deadSessionReasons = new Map<string, Awaited<ReturnType<typeof deadSessionReason>>>()
  const deadSessionReasonOnce = async (sessionId: string) => {
    const key = hashSessionId(sessionId)
    const cached = deadSessionReasons.get(key)
    if (cached === 'gone') return cached
    const reason = await deadSessionReason(sessionId)
    if (reason !== cached) {
      console.log(`[auth] signed out: this browser's session is ${reason}`)
      if (deadSessionReasons.size >= 10_000) deadSessionReasons.clear()
      deadSessionReasons.set(key, reason)
    }
    return reason
  }
  app.get('/auth/status', async (req: Request, res: Response) => {
    const sessionId = getSessionIdFromRequest(req)
    if (!sessionId) { res.json({ authenticated: false }); return }
    const session = await getSessionById(sessionId)
    if (!session) {
      // Cookie not cleared: that could race a new sign-in in another tab.
      const reason = await deadSessionReasonOnce(sessionId)
      // Only a deleted session was signed out; an expired one just ended.
      res.json(reason === 'gone' ? { authenticated: false, signed_out: true } : { authenticated: false })
      return
    }
    res.json({
      authenticated: true,
      instance_url: session.instance.instance_url,
      username: session.token.username,
      scope: session.token.scope,
      app_role: getAppRole(session),
      instance_color: session.token.color,
      // The Timeline Scan tab's green dot.
      timeline_scan_active: timelineScanRunnable(session.instance.id),
      // Its review-count badge, so instances that never use it don't poll.
      timeline_scan_in_use: timelineScanInUse(session.instance.id),
      ...hooks.authStatusExtra?.(session),
    })
  })
  app.use('/auth', createAuthRouter({
    onLoginToken: hooks.onLoginToken,
    onSignedIn: hooks.onSignedIn,
    validateSignup: hooks.validateSignup,
    onDeleteInstance: hooks.onDeleteInstance,
    onInstanceDeleted: hooks.onInstanceDeleted,
    onNewInstanceLinked: hooks.onNewInstanceLinked,
    multiTenant: hooks.multiTenant,
    actsForCustomer: hooks.actsForCustomer,
    onStaffRoleLost: hooks.onStaffRoleLost,
    rejectInstance: hooks.rejectInstance,
  }))
  for (const r of hooks.authRouters ?? []) app.use('/auth', r)

  // Resolve session from cookie and attach to req for all /api routes
  app.use('/api', async (req: Request, res: Response, next: NextFunction) => {
    const sessionId = getSessionIdFromRequest(req)
    if (sessionId) {
      const session = await getSessionById(sessionId)
      if (session) req.session = session
    }
    if (!req.session) {
      res.status(401).json({ error: 'Not authenticated' })
      return
    }
    hooks.onSession?.(req.session)
    if (hooks.apiGate && !(await hooks.apiGate(req, res))) return
    next()
  })

  app.use('/api/scanner', scannerRouter)
  app.use('/api/notifications', notificationRouter)
  app.use('/api/warning-presets', warningPresetRouter)
  app.use('/api/onboarding', onboardingRouter)
  app.use('/api/webhook', webhookConfigRouter)
  app.use('/api/token-storage', tokenStorageRouter)
  app.use('/api', timelineScanRouter)
  app.use('/api', overviewRouter)
  app.use('/api', mastodonProxyRouter)
  app.use('/api', appUsersRouter)
  app.use('/api', createAppAdminRouter(hooks.extraSignupModes))
  for (const r of hooks.apiRouters ?? []) app.use('/api', r)

  // Any unmatched /api request returns JSON 404, not the SPA fallback's HTML.
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' })
  })

  // Serve static files in production
  if (process.env.NODE_ENV === 'production') {
    const staticDir = path.join(process.cwd(), 'dist', 'client')
    app.use(express.static(staticDir))
    app.get('/{*path}', (_req, res) => {
      res.sendFile(path.join(staticDir, 'index.html'))
    })
  }

  hooks.setupErrorHandler?.(app)

  app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
    console.error(err)
    const sentryId = (res as Response & { sentry?: string }).sentry
    const isApiPath = /^\/(api|webhooks|bot-scanner|onboarding\/send|signals|public|health|ready)/.test(req.path)
    if (isApiPath) {
      res.status(500).json({ error: 'Internal server error', sentryId })
      return
    }
    const devDetail = process.env.NODE_ENV !== 'production'
      ? `<pre>${escapeHtml(err.stack ?? err.message)}</pre>`
      : ''
    const sentryLine = sentryId ? `<p class="meta">Error ID: ${escapeHtml(sentryId)}</p>` : ''
    res.status(500).send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Server Error — Fediponics</title>
  <style>${ERROR_PAGE_CSS}</style>
</head>
<body>
  <div class="card">
    <h1>500</h1>
    <h2>Something went wrong</h2>
    <p>An unexpected error occurred. Our team has been notified.</p>
    <a href="/">Back to Home</a>
    ${sentryLine}
    ${devDetail}
  </div>
</body>
</html>`)
  })

  return app
}

export interface StartServerOptions {
  // Must mirror createCoreApp's multiTenant hook — SaaS mode skips
  // single-instance reconciliation. Defaults to single-instance (OSS).
  multiTenant?: boolean
  // SaaS-only hook that resolves FEDIPONICS_ENCRYPTION_KEY from AWS KMS
  // before initEncryption() runs (see src/saas/server/kms.ts). Core has no
  // default implementation and no AWS dependency — the OSS entry point
  // simply doesn't pass this, and the raw env var is used as-is.
  resolveEncryptionKey?: () => Promise<void>
  // Extra clean-up for the daily retention sweep (see retention-sweep.ts).
  retentionTasks?: RetentionTask[]
  // Must mirror createCoreApp's hook: the daily staff re-check calls it too.
  onStaffRoleLost?: AuthHooks['onStaffRoleLost']
}

// Resolves the encryption key (via KMS in SaaS, or the raw env var already
// set in OSS), loads it, and confirms it actually decrypts existing data
// before the server starts serving traffic. Exported separately from
// startServer for direct testing, since startServer's own app.listen()/
// scanner-boot side effects make it unsuitable to exercise in a unit test.
export async function initializeEncryptionAtBoot(resolveEncryptionKey?: () => Promise<void>): Promise<void> {
  try {
    await resolveEncryptionKey?.()
    initEncryption()
    verifyEncryptionKeyAgainstExistingData()
    // Shrinks the window the raw key sits in the environment for a crash
    // dump or misbehaving logger to expose. Safe: initEncryption() has
    // already copied it into its own module-private variable, and nothing
    // else in the app reads this env var again.
    delete process.env.FEDIPONICS_ENCRYPTION_KEY
    delete process.env.FEDIPONICS_ENCRYPTION_KEY_PREVIOUS
  } catch (err) {
    console.error(err)
    process.exit(1)
  }
}

// Refuse to boot a single-instance (OSS) deployment whose database
// already holds an instance for a host other than INSTANCE_DOMAIN. This
// catches an operator changing INSTANCE_DOMAIN across a restart, which
// would otherwise leave the old instance — and its background scanner —
// running under the new "locked" domain.
export function reconcileSingleInstance(multiTenant: boolean): void {
  const locked = getLockedDomain(multiTenant)
  if (locked == null) return // multi-tenant, or single-instance not yet configured
  const mismatched = getAllInstanceUrls().filter(u => normalizeDomain(u) !== locked)
  if (mismatched.length > 0) {
    console.error(
      `[boot] INSTANCE_DOMAIN=${locked} but the database already contains a different instance: ` +
      `${mismatched.join(', ')}. Refusing to start. Set INSTANCE_DOMAIN back to the original host, ` +
      `or remove the old instance's data before switching domains.`
    )
    process.exit(1)
  }
}

// Initialise encryption, run at-rest migration, start listening, boot
// per-instance scanners, wire graceful shutdown. Shared by OSS and SaaS.
export async function startServer(app: express.Express, options: StartServerOptions = {}): Promise<void> {
  const PORT = process.env.PORT ?? 3100

  await initializeEncryptionAtBoot(options.resolveEncryptionKey)
  migrateEncryptAtRest()
  reencryptWithCurrentKey()
  reconcileSingleInstance(options.multiTenant ?? false)
  loadDisposableDomains().catch(() => {})
  loadDisposableAltDomains().catch(() => {})
  startEventLoopMonitoring()

  const server = app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`)
    for (const instanceId of getAllEnabledScannerInstanceIds()) {
      startScanner(instanceId, { jitterFirstRun: true })
    }
    startOnboardingTick()
    startStaffReverifyTick(options.onStaffRoleLost)
    startRetentionSweep(options.retentionTasks)
    // Timeline scan runs in this process. TIMELINE_SCAN_WORKER=1 is for a
    // deployment that runs it in a separate process of its own; leave it
    // unset here, or timeline scan won't run at all.
    if (process.env.TIMELINE_SCAN_WORKER !== '1') new TimelineScanSupervisor().start()
    // Tells PM2 (wait_ready: true) the process is actually listening, so a
    // restart only counts as done once it is. With one forked process the
    // old one is already stopped by then; Caddy holds requests meanwhile.
    process.send?.('ready')
  })

  // PM2's default stop/restart signal is SIGINT, not SIGTERM - handle both so
  // a deploy always drains in-flight requests and stops scanners cleanly
  // instead of PM2 force-killing the process after kill_timeout.
  let shuttingDown = false
  const shutdown = (): void => {
    if (shuttingDown) return
    shuttingDown = true
    for (const instanceId of getAllEnabledScannerInstanceIds()) {
      stopScanner(instanceId)
    }
    // Checkpoint and close once requests drain so no -wal file with recent
    // writes is left beside the database.
    server.close(() => {
      try {
        db.pragma('wal_checkpoint(TRUNCATE)')
        db.close()
      } catch (err) {
        console.error('Database checkpoint on shutdown failed:', err)
      } finally {
        process.exit(0)
      }
    })
    // SSE streams never end by themselves; cut them after a grace period,
    // inside PM2's kill_timeout.
    server.closeIdleConnections()
    setTimeout(() => server.closeAllConnections(), 5000).unref()
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}
