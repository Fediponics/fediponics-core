// Minimal Express app + DB seed helpers for route-level integration tests.
// Mirrors the shape of index.ts (json body, CSRF guard, /api session injection)
// but skips production-only bits — helmet, Sentry, rate limiters, the OAuth
// callback flow, the webhook receiver, static file serving — so tests stay
// hermetic and fast.
//
// Each test file should set `process.env.DB_PATH = ':memory:'` at module-load
// time AND call `vi.resetModules()` then re-import this module from inside a
// `beforeEach` so the DB is fresh per test.

import express, { Request, Response, NextFunction } from 'express'
import authRouter, { getSessionIdFromRequest } from './auth.js'
import scannerRouter from './scanner-routes.js'
import notificationRouter from './notification-routes.js'
import botScannerRouter from './bot-scanner-routes.js'
import mastodonProxyRouter from './api/mastodon-proxy.js'
import { getSessionById } from './db/index.js'

export function buildTestApp() {
  const app = express()
  app.use(express.json({ limit: '50kb' }))

  // /bot-scanner is mounted BEFORE the CSRF guard and session middleware in
  // production. Keep the same ordering here so tests catch any accidental
  // dependency on session state.
  app.use('/bot-scanner', botScannerRouter)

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
    next()
  })

  app.use('/api/scanner', scannerRouter)
  app.use('/api/notifications', notificationRouter)
  app.use('/api', mastodonProxyRouter)

  return app
}

// Seeds the DB with an instance + token + session and returns the cookie value
// that supertest can use as `Cookie: session=<id>` to authenticate. The token's
// scope defaults to admin:read admin:write — enough to satisfy every per-instance
// scanner route except the welcome-post path (which doesn't matter in tests).
export async function seedSession(opts: { instanceUrl?: string; scope?: string; appUserId?: number } = {}) {
  const rawDb = (await import('./db/index.js')).default
  const { createSession } = await import('./db/index.js')
  const inst = rawDb.prepare(
    'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
  ).run(opts.instanceUrl ?? 'https://test.social', 'cid', 'csec')
  const instanceId = inst.lastInsertRowid as number
  const appUserId = opts.appUserId ?? (rawDb.prepare('INSERT INTO app_users DEFAULT VALUES').run().lastInsertRowid as number)
  const tok = rawDb.prepare(
    'INSERT INTO tokens (instance_id, access_token, token_type, scope, app_user_id) VALUES (?, ?, ?, ?, ?)'
  ).run(instanceId, 'access-token-value', 'Bearer', opts.scope ?? 'admin:read admin:write', appUserId)
  const tokenId = tok.lastInsertRowid as number
  const sessionId = createSession(tokenId)
  return { instanceId, tokenId, sessionId, appUserId, cookie: `session=${sessionId}` }
}
