// Express app + DB seed helpers for route-level integration tests.
//
// buildTestApp delegates to the REAL createCoreApp factory (rate limiting
// disabled) so tests validate the production middleware order rather
// than a hand-maintained parallel app that could drift.
//
// Each test file should set `DB_PATH = ':memory:'` at module-load time
// AND call `vi.resetModules()` then re-import this module inside a
// `beforeEach` so the DB is fresh per test.

import { createCoreApp, type CoreAppHooks } from './create-app.js'
import { FULL_SCOPES } from './oauth-scopes.js'

export function buildTestApp(hooks: CoreAppHooks = {}) {
  return createCoreApp(hooks, { rateLimiting: false })
}

// Seeds the DB with an instance + token + session, returning the cookie
// value for `Cookie: session=<id>`. Scope defaults to admin:read
// admin:write, enough for every per-instance scanner route.
export async function seedSession(opts: { instanceUrl?: string; scope?: string; appUserId?: string } = {}) {
  const rawDb = (await import('./db/index.js')).default
  const { createSession, newId, setUpNewInstance } = await import('./db/index.js')
  const instanceId = newId()
  setUpNewInstance(instanceId, () => rawDb.prepare(
    'INSERT INTO instances (id, instance_url, client_id, client_secret, registered_scope) VALUES (?, ?, ?, ?, ?)'
  ).run(instanceId, opts.instanceUrl ?? 'https://test.social', 'cid', 'csec', FULL_SCOPES))
  const appUserId = opts.appUserId ?? (() => { const id = newId(); rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(id); return id })()
  const tokenId = newId()
  rawDb.prepare(
    'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, app_user_id) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(tokenId, instanceId, 'access-token-value', 'Bearer', opts.scope ?? 'admin:read admin:write', appUserId)
  const sessionId = await createSession(tokenId)
  return { instanceId, tokenId, sessionId, appUserId, cookie: `session=${sessionId}` }
}
