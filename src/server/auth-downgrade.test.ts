import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// /auth/downgrade and /auth/callback use instanceFetch (undici) for the
// Mastodon revoke call, OAuth token exchange, and verify_credentials — none
// of those go through globalThis.fetch, so mock the ssrf module directly.
const instanceFetchSpy = vi.fn(async () => new Response('{}', { status: 200 }))
vi.mock('./ssrf.js', async () => {
  const actual = await vi.importActual<typeof import('./ssrf.js')>('./ssrf.js')
  return { ...actual, instanceFetch: instanceFetchSpy }
})

async function loadApp() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(), db, seedSession }
}

// Scripts hardenedFetch to answer /oauth/token then verify_credentials with
// the supplied scope + username, matching the pattern in scanner-user-intent.test.ts.
function scriptMastodon({ scope, username }: { scope: string; username: string }) {
  let call = 0
  instanceFetchSpy.mockImplementation(async () => {
    call++
    if (call === 1) {
      return new Response(JSON.stringify({ access_token: 'new-token', token_type: 'Bearer', scope }), { status: 200 })
    }
    if (call === 2) {
      return new Response(JSON.stringify({ username, display_name: username, role: { name: 'Admin', permissions: '1' } }), { status: 200 })
    }
    return new Response('{}', { status: 200 })
  })
}

// Regression coverage for a real production lockout: /auth/downgrade used
// to call deleteToken(), severing the (instance_id, username) ->
// app_user_id link. With no session cookie left, the next login looked
// like a stranger signing up, so invite_only signup_mode rejected an
// account that already held an owner/admin role.
describe('POST /auth/downgrade — re-login afterward must not be gated as a new signup', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  it('lets an existing owner re-authenticate under invite_only right after downgrading their only session', async () => {
    const { cookie, instanceId, appUserId, tokenId } = await env.seedSession({ scope: 'read admin:read admin:write' })
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('stefan', tokenId)
    rawDb.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(appUserId, 'owner')
    env.db.setHomeSignupMode('invite_only')

    const downgradeRes = await request(env.app).post('/auth/downgrade').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(downgradeRes.status).toBe(200)

    // Re-login with NO cookie (downgrade cleared it) — same identity as before.
    scriptMastodon({ scope: 'read admin:read', username: 'stefan' })
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null)
    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expect(res.headers.location).not.toMatch(/error=/)
  })

  it('keeps the (instance, username) -> app_user_id link alive by clearing scope instead of deleting the row', async () => {
    const { cookie, tokenId, instanceId, appUserId } = await env.seedSession({ scope: 'read admin:read admin:write' })
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('stefan', tokenId)

    await request(env.app).post('/auth/downgrade').set('Cookie', cookie).set('x-requested-with', 'test')

    const row = rawDb.prepare('SELECT app_user_id, scope FROM tokens WHERE instance_id = ? AND username = ?')
      .get(instanceId, 'stefan') as { app_user_id: string | null; scope: string | null } | undefined
    expect(row).toBeDefined()
    expect(row!.app_user_id).toBe(appUserId)
    expect(row!.scope).toBeNull()
  })

  it('still clears the session and cookie', async () => {
    const { cookie, sessionId } = await env.seedSession()
    const res = await request(env.app).post('/auth/downgrade').set('Cookie', cookie).set('x-requested-with', 'test')

    expect(res.headers['set-cookie'][0]).toMatch(/^session=;/)
    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM sessions WHERE id = ?').get((await import('./db/index.js')).hashSessionId(sessionId))).toBeUndefined()
  })

  it('clears every tool choice of the downgraded account, and their next sign-in asks for nothing more', async () => {
    const { cookie, tokenId, instanceId } = await env.seedSession()
    env.db.setScannerPreferredToken(instanceId, tokenId)
    await env.db.setOnboardingPreferredToken(instanceId, tokenId)

    await request(env.app).post('/auth/downgrade').set('Cookie', cookie).set('x-requested-with', 'test')

    expect(env.db.getScannerPreferredTokenId(instanceId)).toBeNull()
    expect((await env.db.getOnboardingConfig(instanceId)).preferred_token_id).toBeNull()
  })
})

// The same lockout via /auth/logout, which used to delete an unused token's row.
describe('POST /auth/logout — signing back in is the same person', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  async function logOutAndBackIn(ephemeral: boolean) {
    const { cookie, instanceId, appUserId, tokenId } = await env.seedSession({ scope: 'read admin:read admin:write' })
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('stefan', tokenId)
    rawDb.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(appUserId, 'owner')
    if (ephemeral) env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    env.db.setHomeSignupMode('invite_only')

    await request(env.app).post('/auth/logout').set('Cookie', cookie).set('x-requested-with', 'test')

    scriptMastodon({ scope: 'read admin:read', username: 'stefan' })
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null)
    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)
    const row = rawDb.prepare('SELECT app_user_id FROM tokens WHERE instance_id = ? AND username = ?')
      .get(instanceId, 'stefan') as { app_user_id: string }
    return { res, appUserId, row }
  }

  for (const ephemeral of [false, true]) {
    it(`keeps the app user${ephemeral ? ' in ephemeral mode' : ''}, so invite_only lets the owner back in`, async () => {
      const { res, appUserId, row } = await logOutAndBackIn(ephemeral)
      expect(res.headers.location).not.toMatch(/error=/)
      expect(row.app_user_id).toBe(appUserId)
    })
  }
})
