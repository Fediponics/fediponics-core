import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'

async function loadApp() {
  vi.resetModules()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(), db, seedSession }
}

describe('tokenHasScope', () => {
  beforeEach(() => vi.resetModules())

  it('returns true when the exact scope is granted', async () => {
    const { tokenHasScope } = await import('../shared/scope.js')
    expect(tokenHasScope('read admin:read admin:write', 'admin:write')).toBe(true)
    expect(tokenHasScope('read write:statuses', 'write:statuses')).toBe(true)
  })

  it('returns false when only a sibling write scope is granted', async () => {
    const { tokenHasScope } = await import('../shared/scope.js')
    // write:statuses does NOT cover admin:write
    expect(tokenHasScope('read write:statuses admin:read', 'admin:write')).toBe(false)
    // admin:write does NOT cover write:statuses
    expect(tokenHasScope('read admin:write admin:read', 'write:statuses')).toBe(false)
  })

  it('treats `write` as a parent of any write:* subscope', async () => {
    const { tokenHasScope } = await import('../shared/scope.js')
    expect(tokenHasScope('read write admin:read', 'write:statuses')).toBe(true)
    expect(tokenHasScope('read write', 'write:media')).toBe(true)
  })

  it('does NOT treat `write` as a parent of admin:write', async () => {
    const { tokenHasScope } = await import('../shared/scope.js')
    // Mastodon's `write` covers user-level writes, not admin actions.
    expect(tokenHasScope('read write admin:read', 'admin:write')).toBe(false)
  })

  it('returns false for null/undefined/empty scope', async () => {
    const { tokenHasScope } = await import('../shared/scope.js')
    expect(tokenHasScope(null, 'admin:write')).toBe(false)
    expect(tokenHasScope(undefined, 'admin:write')).toBe(false)
    expect(tokenHasScope('', 'admin:write')).toBe(false)
  })

  it('handles odd whitespace in the scope string', async () => {
    const { tokenHasScope } = await import('../shared/scope.js')
    expect(tokenHasScope('  read   admin:write  ', 'admin:write')).toBe(true)
  })
})

describe('tokenHasAnyWriteScope', () => {
  beforeEach(() => vi.resetModules())

  it('returns true when admin:write is granted', async () => {
    const { tokenHasAnyWriteScope } = await import('../shared/scope.js')
    expect(tokenHasAnyWriteScope('read admin:read admin:write')).toBe(true)
  })

  it('returns true when write:statuses is granted', async () => {
    const { tokenHasAnyWriteScope } = await import('../shared/scope.js')
    expect(tokenHasAnyWriteScope('read write:statuses')).toBe(true)
  })

  it('returns true when the catch-all `write` is granted', async () => {
    const { tokenHasAnyWriteScope } = await import('../shared/scope.js')
    expect(tokenHasAnyWriteScope('read write')).toBe(true)
  })

  it('returns false for read-only token', async () => {
    const { tokenHasAnyWriteScope } = await import('../shared/scope.js')
    expect(tokenHasAnyWriteScope('read admin:read')).toBe(false)
  })

  it('returns false for null/undefined/empty', async () => {
    const { tokenHasAnyWriteScope } = await import('../shared/scope.js')
    expect(tokenHasAnyWriteScope(null)).toBe(false)
    expect(tokenHasAnyWriteScope(undefined)).toBe(false)
    expect(tokenHasAnyWriteScope('')).toBe(false)
  })
})

describe('mastodon-proxy — elevation_required on missing scope', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 403 elevation_required {needed:admin:write} when posting an account action with read-only scope', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })
    const res = await request(env.app)
      .post('/api/admin/accounts/123/action')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ type: 'suspend' })

    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: 'elevation_required', needed: 'admin:write' })
  })

  it('returns 403 elevation_required {needed:write:statuses} when deleting a status with read-only scope', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })
    const res = await request(env.app)
      .delete('/api/statuses/abc')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: 'elevation_required', needed: 'write:statuses' })
  })

  it('returns 403 elevation_required when token has write:statuses but action needs admin:write', async () => {
    // Sibling write scope is not enough for admin actions.
    const { cookie } = await env.seedSession({ scope: 'read write:statuses admin:read' })
    const res = await request(env.app)
      .post('/api/admin/accounts/123/action')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ type: 'suspend' })

    expect(res.status).toBe(403)
    expect(res.body.error).toBe('elevation_required')
  })

  it('does NOT short-circuit GET requests on a read-only token', async () => {
    // The gate is only for non-GET. GETs should reach the upstream fetch and
    // fail with a different error (no network mock). The point is: it's not
    // a 403 elevation_required.
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })
    const res = await request(env.app)
      .get('/api/admin/accounts/123')
      .set('Cookie', cookie)
    expect(res.body?.error).not.toBe('elevation_required')
  })

  it('passes the gate when the granted scope satisfies the requirement (then fails at the network layer)', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read admin:write' })
    const res = await request(env.app)
      .post('/api/admin/accounts/123/action')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ type: 'suspend' })

    // We didn't stub the upstream Mastodon call — the request reaches the
    // fetch layer and fails (502). The crucial assertion is that the gate
    // did NOT return 403 elevation_required.
    expect(res.status).not.toBe(403)
    expect(res.body?.error).not.toBe('elevation_required')
  })
})

describe('POST /api/scanner/config — elevation_required gating', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('rejects enabling welcome_post_enabled when scanner token lacks write:statuses', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ welcome_post_enabled: true })

    expect(res.status).toBe(403)
    expect(res.body.error).toBe('elevation_required')
    expect(res.body.needed).toBe('write:statuses')
    expect(res.body.code).toBe('missing_write_statuses_scope')
  })

  it('rejects enabling auto-action (silence_enabled) when scanner token lacks admin:write', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ silence_enabled: true })

    expect(res.status).toBe(403)
    expect(res.body.error).toBe('elevation_required')
    expect(res.body.needed).toBe('admin:write')
    expect(res.body.code).toBe('missing_admin_write_scope')
  })

  it('accepts auto-action toggles when the scanner token has admin:write', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read admin:write' })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ silence_enabled: true })

    expect(res.status).toBe(200)
  })

  it('accepts welcome_post_enabled when the scanner token has write:statuses', async () => {
    const { cookie } = await env.seedSession({ scope: 'read write:statuses admin:read admin:write' })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ welcome_post_enabled: true })

    expect(res.status).toBe(200)
  })

  it('accepts welcome_post_enabled when the scanner token has the write catch-all (parent of write:statuses)', async () => {
    // Regression guard for fix #3: the guard previously used .includes('write:statuses')
    // which rejected a token with the `write` parent scope. tokenHasScope correctly
    // accepts it because Mastodon's `write` covers all write:* subscopes.
    const { cookie } = await env.seedSession({ scope: 'read write admin:read admin:write' })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ welcome_post_enabled: true })

    expect(res.status).toBe(200)
  })
})
