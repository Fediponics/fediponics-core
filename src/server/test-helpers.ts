// Express app + DB seed helpers for route-level integration tests.
//
// buildTestApp delegates to the REAL createCoreApp factory (with rate limiting
// disabled, since tests fire many requests from one IP) so tests validate the
// production middleware order — CSRF guard, /api session injection, the
// /bot-scanner-before-CSRF mount, and the /api JSON-404 fallback — rather than a
// hand-maintained parallel app that could silently drift. Static file serving
// stays off because NODE_ENV is not 'production' under vitest.
//
// Each test file should set `process.env.DB_PATH = ':memory:'` at module-load
// time AND call `vi.resetModules()` then re-import this module from inside a
// `beforeEach` so the DB is fresh per test.

import { createCoreApp } from './create-app.js'

export function buildTestApp() {
  return createCoreApp({}, { rateLimiting: false })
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
