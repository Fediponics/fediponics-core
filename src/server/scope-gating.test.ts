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

  it('rejects enabling auto-action (silence_enabled) + the scanner master toggle when the token lacks admin:write', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ silence_enabled: true, enabled: true })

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
      .send({ silence_enabled: true, enabled: true })

    expect(res.status).toBe(200)
  })

  // The guard only matters once the scanner can actually run unattended
  // (scheduled or webhook — both gated by `enabled`). Saving auto-action
  // toggles while the scanner stays off doesn't need admin:write: nothing
  // will try to act without a human present, and a scan run without scope
  // already degrades to a skip-and-warn (scanner-run-helpers.ts) rather
  // than failing outright.
  it('accepts turning on an auto-action while the scanner master toggle stays off, without admin:write', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ silence_enabled: true })

    expect(res.status).toBe(200)
    expect(res.body.config.enabled).toBe(false)
  })

  it('rejects toggling an auto-action on without admin:write when the scanner was already enabled', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession({ scope: 'read admin:read' })
    env.db.setScannerPreferredToken(instanceId, tokenId)
    env.db.updateScannerConfig(instanceId, { enabled: true, freeze_enabled: false })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ freeze_enabled: true })

    expect(res.status).toBe(403)
    expect(res.body.error).toBe('elevation_required')
  })

  it("checks the scanner's chosen account, not the caller's, and names it", async () => {
    const { cookie, instanceId } = await env.seedSession({ scope: 'read admin:read admin:write' })
    const botId = globalThis.crypto.randomUUID()
    env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'tok-bot', 'Bearer', 'read admin:read', 'bot')").run(botId, instanceId)
    env.db.setScannerPreferredToken(instanceId, botId)
    env.db.updateScannerConfig(instanceId, { enabled: true, freeze_enabled: false })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ freeze_enabled: true })

    expect(res.status).toBe(403)
    expect(res.body.detail).toBe("The bot scanner's account (@bot) needs write access to take auto-actions on accounts.")
  })

  it("says the enabled scanner's chosen account is signed out, rather than asking to choose one", async () => {
    const { cookie, instanceId } = await env.seedSession({ scope: 'read admin:read' })
    const botId = globalThis.crypto.randomUUID()
    env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, '', 'Bearer', NULL, 'alice')").run(botId, instanceId)
    env.db.setScannerPreferredToken(instanceId, botId)
    env.db.updateScannerConfig(instanceId, { enabled: true, freeze_enabled: false })

    const res = await request(env.app).post('/api/scanner/config').set('Cookie', cookie).set('x-requested-with', 'test').send({ freeze_enabled: true })

    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/^The bot scanner's account @alice is signed out/)
  })

  it('asks for an account rather than elevation when the enabled scanner has none to run as', async () => {
    const { cookie, instanceId } = await env.seedSession({ scope: 'read admin:read' })
    env.db.updateScannerConfig(instanceId, { enabled: true, freeze_enabled: false })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ freeze_enabled: true })

    expect(res.status).toBe(409)
  })

  // Regression: a caller could otherwise dodge the gate by splitting it
  // across two requests — enable the auto-action while the scanner is off
  // (unguarded, since nothing runs yet), then flip `enabled` alone in a
  // later request that never re-sends the auto-action field, so a
  // body-only check would see nothing to gate.
  it('rejects turning the scanner on in a later request that does not re-send an already-enabled auto-action, without admin:write', async () => {
    const { cookie, instanceId } = await env.seedSession({ scope: 'read admin:read' })

    const first = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ freeze_enabled: true })
    expect(first.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).freeze_enabled).toBe(true)

    const second = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ enabled: true })

    expect(second.status).toBe(403)
    expect(second.body.error).toBe('elevation_required')
    expect(env.db.getOrCreateScannerConfig(instanceId).enabled).toBe(false)
  })

  // Regression: silence_enabled/freeze_enabled default to true, and the
  // client always resubmits the whole form on save. A user with a
  // read-only token turning on "Ephemeral — API only" (which doesn't
  // itself need admin:write — scans run via a caller-supplied BYO token,
  // not the session's stored one) was getting rejected because the
  // still-true defaults tripped the auto-action scope guard.
  it('accepts enabling ephemeral_token_mode alongside default (true) auto-action toggles, without admin:write', async () => {
    const { cookie, instanceId } = await env.seedSession({ scope: 'read admin:read' })
    // Simulate the scanner already being live — ephemeral mode should
    // suppress the guard regardless, since it forces `enabled` off anyway.
    env.db.updateScannerConfig(instanceId, { enabled: true })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ephemeral_token_mode: true, silence_enabled: true, freeze_enabled: true })

    expect(res.status).toBe(200)
    expect(res.body.config.ephemeral_token_mode).toBe(true)
  })

  it('still rejects enabling an auto-action without admin:write when turning ephemeral off and enabling the scanner', async () => {
    const { cookie, instanceId } = await env.seedSession({ scope: 'read admin:read' })
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true, silence_enabled: false })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ephemeral_token_mode: false, silence_enabled: true, enabled: true })

    expect(res.status).toBe(403)
    expect(res.body.error).toBe('elevation_required')
  })

})

// Authoring onboarding posts (and toggling them on) is intentionally NOT
// scope-gated — a read-only admin can fully configure onboarding. Whether a
// post actually gets sent depends on which token is selected via
// /api/onboarding/config (see below), not on the session's own scope.
describe('POST /api/onboarding/posts — no scope gating', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('accepts creating an enabled post with a read-only session token', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })

    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Welcome!', visibility: 'unlisted', delay_minutes: 0 })

    expect(res.status).toBe(200)
    expect(res.body.post.enabled).toBe(true)
  })

  it('accepts creating a disabled post with a read-only session token', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })

    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Welcome!', visibility: 'unlisted', delay_minutes: 0, enabled: false })

    expect(res.status).toBe(200)
    expect(res.body.post.enabled).toBe(false)
  })
})

describe('POST /api/onboarding/config — no scope gating on the master toggle', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('accepts turning onboarding on with a read-only session token', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })

    const res = await request(env.app)
      .post('/api/onboarding/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ enabled: true })

    expect(res.status).toBe(200)
    expect(res.body.enabled).toBe(true)
  })

  it('lists a read-only token as disabled (not selectable) in the available list', async () => {
    const { cookie } = await env.seedSession({ scope: 'read admin:read' })

    const res = await request(env.app)
      .get('/api/onboarding/config')
      .set('Cookie', cookie)

    expect(res.status).toBe(200)
    expect(res.body.available).toHaveLength(1)
    expect(res.body.available[0].scope).toBe('read admin:read')
  })
})
