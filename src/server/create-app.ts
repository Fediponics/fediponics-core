import crypto from 'crypto'
import express, { Request, Response, NextFunction, Router, RequestHandler } from 'express'
import path from 'path'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import authRouter, { getSessionIdFromRequest } from './auth.js'
import mastodonProxyRouter from './api/mastodon-proxy.js'
import scannerRouter from './scanner-routes.js'
import notificationRouter from './notification-routes.js'
import botScannerRouter from './bot-scanner-routes.js'
import {
  getSessionById,
  getOrCreateScannerConfig,
  getInstanceIdByHostname,
  getPublicScannerProfile,
  getAllEnabledScannerInstanceIds,
  migrateEncryptAtRest,
} from './db/index.js'
import { startScanner, stopScanner, runScan, isScannerGloballyDisabled } from './scanner.js'
import { initEncryption } from './encryption.js'

// Injection surface for the SaaS layer. With no hooks, createCoreApp produces a
// complete standalone OSS server (auth + scanner + notifications + bot-scanner +
// the Mastodon proxy + static client serving).
export interface CoreAppHooks {
  // Extra routers mounted under /api, after the core Mastodon proxy and after
  // the session-injection middleware (so req.session is available).
  apiRouters?: Router[]
  // Extra top-level mounts applied BEFORE the CSRF guard and the /api session
  // middleware — i.e. they bypass both. Only for endpoints that authenticate
  // themselves and don't need CSRF (e.g. the Pirsch analytics proxy).
  preAuthMounts?: { path: string; handler: RequestHandler }[]
  // Invoked when an async webhook-triggered scan fails (e.g. Sentry capture).
  onWebhookError?: (err: unknown, instanceId: number) => void
  // Invoked in the /api session middleware with the resolved session
  // (e.g. Sentry.setUser).
  onSession?: (session: NonNullable<Request['session']>) => void
  // Attach an error handler before the built-in JSON 500 handler
  // (e.g. Sentry.setupExpressErrorHandler).
  setupErrorHandler?: (app: express.Express) => void
}

export interface CoreAppOptions {
  // Enable express-rate-limit middleware. Disabled by the integration test
  // harness, which fires many requests from one IP and would otherwise trip
  // the limiters; on in production.
  rateLimiting?: boolean
}

export function createCoreApp(hooks: CoreAppHooks = {}, options: CoreAppOptions = {}): express.Express {
  const { rateLimiting = true } = options
  const passthrough: RequestHandler = (_req, _res, next) => next()
  // When rate limiting is disabled (tests) each limiter becomes a no-op, so the
  // real middleware ORDER is still exercised without the request-count caps.
  const limiter = (opts: Parameters<typeof rateLimit>[0]): RequestHandler =>
    rateLimiting ? rateLimit(opts) : passthrough

  const app = express()
  // Trust the first proxy in front of the app (nginx/caddy) so rate limiting
  // uses the real client IP from X-Forwarded-For. Set TRUST_PROXY=false to disable.
  const trustProxy = process.env.TRUST_PROXY ?? '1'
  if (trustProxy !== 'false') app.set('trust proxy', isNaN(Number(trustProxy)) ? trustProxy : Number(trustProxy))
  app.use(helmet({ contentSecurityPolicy: { directives: { ...helmet.contentSecurityPolicy.getDefaultDirectives(), 'img-src': ["'self'", 'data:', 'https:'] } } }))

  // Webhook receiver — before json() and CSRF middleware; uses raw body for HMAC verification
  app.post('/webhooks/:instanceId', express.raw({ type: '*/*', limit: '100kb' }), (req: Request, res: Response) => {
    const instanceId = Number(req.params.instanceId)
    if (isNaN(instanceId)) { res.status(400).end(); return }

    const config = getOrCreateScannerConfig(instanceId)
    if (!config.enabled || !config.webhook_secret) {
      res.status(404).end(); return
    }

    const signature = req.headers['x-hub-signature'] as string | undefined
    if (!signature) { res.status(401).end(); return }

    const expected = 'sha256=' + crypto.createHmac('sha256', config.webhook_secret)
      .update(req.body as Buffer)
      .digest('hex')

    try {
      if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
        res.status(401).end(); return
      }
    } catch {
      res.status(401).end(); return
    }

    let payload: { event?: string }
    try {
      payload = JSON.parse((req.body as Buffer).toString()) as { event?: string }
    } catch {
      res.status(400).end(); return
    }
    if (payload.event === 'account.created') {
      if (isScannerGloballyDisabled()) {
        console.log(`[webhook:${instanceId}] account.created — scan skipped (globally disabled)`)
      } else {
        console.log(`[webhook:${instanceId}] account.created — triggering scan`)
        runScan(instanceId).catch(err => {
          console.error(`[webhook:${instanceId}] runScan failed:`, err)
          hooks.onWebhookError?.(err, instanceId)
        })
      }
    }

    res.status(200).end()
  })

  app.use(express.json({ limit: '50kb' }))

  const authLimiter = limiter({
    windowMs: 15 * 60 * 1000,
    // Applied to both /auth/login and /auth/callback, so each full OAuth round
    // trip consumes 2. Default 30 = ~15 logins/15 min per IP. Env-tunable so the
    // e2e suite (which drives ~20 logins from one IP) can raise it without
    // weakening the production default.
    max: Number(process.env.AUTH_RATE_LIMIT_MAX ?? 30),
    standardHeaders: true,
    legacyHeaders: false,
  })
  const signupModeLimiter = limiter({
    windowMs: 15 * 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
  })
  const waitlistLimiter = limiter({
    windowMs: 60 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
  })
  const scannerProfileLimiter = limiter({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
  })
  // Stateless bot-scanner endpoint: cheap IP-based limit absorbs unverified
  // noise before any Mastodon call. A stricter per-instance limit (1/min) runs
  // inside the route handler after token verification.
  const botScannerIpLimiter = limiter({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
  })
  app.use('/auth/login', authLimiter)
  app.use('/auth/callback', authLimiter)
  app.use('/auth/signup-mode', signupModeLimiter)
  app.use('/auth/waitlist', waitlistLimiter)

  for (const m of hooks.preAuthMounts ?? []) app.use(m.path, m.handler)

  // Scanner profile — requires any valid session (GET only, no CSRF needed)
  app.get('/public/scanner/:hostname', scannerProfileLimiter, (req: Request, res: Response) => {
    const sessionId = getSessionIdFromRequest(req)
    if (!sessionId || !getSessionById(sessionId)) { res.status(401).json({ error: 'Not authenticated' }); return }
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
  app.use('/auth', authRouter)

  // Resolve session from cookie and attach to req for all /api routes
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const sessionId = getSessionIdFromRequest(req)
    if (sessionId) {
      const session = getSessionById(sessionId)
      if (session) req.session = session
    }
    if (!req.session) {
      res.status(401).json({ error: 'Not authenticated' })
      return
    }
    hooks.onSession?.(req.session)
    next()
  })

  app.use('/api/scanner', scannerRouter)
  app.use('/api/notifications', notificationRouter)
  app.use('/api', mastodonProxyRouter)
  for (const r of hooks.apiRouters ?? []) app.use('/api', r)

  // Any unmatched /api request returns JSON 404 — prevents the SPA fallback below
  // from serving HTML to JSON clients.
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

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err)
    res.status(500).json({ error: 'Internal server error', sentryId: (res as Response & { sentry?: string }).sentry })
  })

  return app
}

// Initialise encryption, run at-rest migration, start listening, boot the
// per-instance scanners, and wire graceful shutdown. Shared by both the OSS and
// SaaS entry points.
export function startServer(app: express.Express): void {
  const PORT = process.env.PORT ?? 3000

  try {
    initEncryption()
  } catch (err) {
    console.error(err)
    process.exit(1)
  }
  migrateEncryptAtRest()

  const server = app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`)
    for (const instanceId of getAllEnabledScannerInstanceIds()) {
      startScanner(instanceId)
    }
  })

  process.on('SIGTERM', () => {
    for (const instanceId of getAllEnabledScannerInstanceIds()) {
      stopScanner(instanceId)
    }
    server.close()
  })
}
