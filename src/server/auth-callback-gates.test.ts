import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// The callback reaches Mastodon through instanceFetch.
const instanceFetchSpy = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }))
vi.mock('./ssrf.js', async () => {
  const actual = await vi.importActual<typeof import('./ssrf.js')>('./ssrf.js')
  return { ...actual, instanceFetch: instanceFetchSpy }
})

async function loadApp(hooks: import('./create-app.js').CoreAppHooks = {}) {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(hooks), db, rawDb: db.default, seedSession }
}

type Env = Awaited<ReturnType<typeof loadApp>>

// Mastodon answers as `username`, an instance admin, unless told otherwise.
function scriptMastodon(username: string, opts: { verifyStatus?: number } = {}) {
  instanceFetchSpy.mockImplementation(async (url: string) => {
    if (url.endsWith('/oauth/token')) {
      return new Response(JSON.stringify({ access_token: 'new-token', token_type: 'Bearer', scope: 'read admin:read' }), { status: 200 })
    }
    if (url.endsWith('/verify_credentials')) {
      if (opts.verifyStatus) return new Response('', { status: opts.verifyStatus })
      return new Response(JSON.stringify({ username, display_name: username, role: { name: 'Admin', permissions: '1' } }), { status: 200 })
    }
    return new Response('{}', { status: 200 })
  })
}

async function callback(env: Env, instanceId: string) {
  const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null)
  return request(env.app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)
}

const sessionCookie = (res: request.Response) => [res.headers['set-cookie'] ?? []].flat().find(c => /^session=[^;]/.test(c))
const tokenFor = (env: Env, username: string) => env.rawDb.prepare('SELECT id FROM tokens WHERE username = ?').get(username)

// Someone already holds a role, so the home signup mode applies to newcomers.
async function withExistingUser(env: Env) {
  const seeded = await env.seedSession()
  env.rawDb.prepare("INSERT INTO app_user_roles (app_user_id, role) VALUES (?, 'owner')").run(seeded.appUserId)
  return seeded
}

describe('GET /auth/callback — who may sign in', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  it('turns away a user blocked on that instance, with no session or token', async () => {
    const { instanceId } = await env.seedSession()
    env.rawDb.prepare('INSERT INTO blocked_app_users (id, username, instance_url) VALUES (?, ?, ?)').run(env.db.newId(), 'mallory', 'https://test.social')
    scriptMastodon('mallory')

    const res = await callback(env, instanceId)

    expect(res.headers.location).toMatch(/\/signin\?error=blocked$/)
    expect(sessionCookie(res)).toBeUndefined()
    expect(tokenFor(env, 'mallory')).toBeUndefined()
  })

  it('lets in someone of the same name blocked only on another instance', async () => {
    const { instanceId } = await env.seedSession()
    env.rawDb.prepare('INSERT INTO blocked_app_users (id, username, instance_url) VALUES (?, ?, ?)').run(env.db.newId(), 'alice', 'https://other.social')
    scriptMastodon('alice')

    const res = await callback(env, instanceId)

    expect(res.headers.location).not.toMatch(/error=/)
    expect(sessionCookie(res)).toBeDefined()
  })

  it('turns away a newcomer while signups are closed', async () => {
    const { instanceId } = await withExistingUser(env)
    env.db.setHomeSignupMode('closed')
    scriptMastodon('newcomer')

    const res = await callback(env, instanceId)

    expect(res.headers.location).toMatch(/\/signin\?error=signup_closed$/)
    expect(sessionCookie(res)).toBeUndefined()
    expect(tokenFor(env, 'newcomer')).toBeUndefined()
  })

  it('lets the very first user in even with signups closed', async () => {
    const { instanceId } = await env.seedSession()
    env.db.setHomeSignupMode('closed')
    scriptMastodon('founder')

    const res = await callback(env, instanceId)

    expect(res.headers.location).not.toMatch(/error=/)
    expect(sessionCookie(res)).toBeDefined()
  })

  it('lets a returning user with a role in while signups are closed', async () => {
    const { instanceId, tokenId } = await withExistingUser(env)
    env.rawDb.prepare("UPDATE tokens SET username = 'regular' WHERE id = ?").run(tokenId)
    env.db.setHomeSignupMode('closed')
    scriptMastodon('regular')

    const res = await callback(env, instanceId)

    expect(res.headers.location).not.toMatch(/error=/)
    expect(sessionCookie(res)).toBeDefined()
  })

  it('in invite-only mode, asks the hook and lets in an invited newcomer', async () => {
    const validateSignup = vi.fn(async () => true)
    env = await loadApp({ validateSignup })
    const { instanceId } = await withExistingUser(env)
    env.db.setHomeSignupMode('invite_only')
    scriptMastodon('invited')

    const res = await callback(env, instanceId)

    expect(validateSignup).toHaveBeenCalledWith(expect.any(String), '@invited@test.social', instanceId)
    expect(res.headers.location).not.toMatch(/error=/)
    expect(sessionCookie(res)).toBeDefined()
  })

  it('in invite-only mode, turns away a newcomer the hook rejects', async () => {
    env = await loadApp({ validateSignup: async () => false })
    const { instanceId } = await withExistingUser(env)
    env.db.setHomeSignupMode('invite_only')
    scriptMastodon('uninvited')

    const res = await callback(env, instanceId)

    expect(res.headers.location).toMatch(/\/signin\?error=invite_required$/)
    expect(sessionCookie(res)).toBeUndefined()
    expect(tokenFor(env, 'uninvited')).toBeUndefined()
  })

  it('fails closed on an unrecognised signup mode with no hook to ask', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { instanceId } = await withExistingUser(env)
      env.db.setHomeSignupMode('something_new')
      scriptMastodon('newcomer')

      const res = await callback(env, instanceId)

      expect(res.headers.location).toMatch(/error=invite_required$/)
      expect(sessionCookie(res)).toBeUndefined()
    } finally {
      warn.mockRestore()
    }
  })
})

describe('GET /auth/callback — refused sign-ins', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  const revokeCalls = () => instanceFetchSpy.mock.calls.filter(([url]) => url.endsWith('/oauth/revoke'))
  const detail = (instanceId: string) => env.db.getInstanceDetail(instanceId)!

  it('records the reason on the instance and revokes the unused token', async () => {
    env = await loadApp({ validateSignup: async () => false })
    const { instanceId } = await withExistingUser(env)
    env.db.setHomeSignupMode('invite_only')
    scriptMastodon('uninvited')

    await callback(env, instanceId)

    expect(detail(instanceId)).toMatchObject({ sign_in_failures: 1, last_sign_in_failure: 'invite_required', last_sign_in_failure_at: expect.any(Number) })
    expect(revokeCalls()).toHaveLength(1)
    expect(String(revokeCalls()[0][1]?.body)).toContain('token=new-token')
  })

  it('never revokes a token Mastodon reused from one stored here', async () => {
    const { instanceId, tokenId } = await withExistingUser(env)
    env.rawDb.prepare("UPDATE tokens SET username = 'mallory', access_token = 'new-token' WHERE id = ?").run(tokenId)
    env.rawDb.prepare('INSERT INTO blocked_app_users (id, username, instance_url) VALUES (?, ?, ?)').run(env.db.newId(), 'mallory', 'https://test.social')
    scriptMastodon('mallory')

    const res = await callback(env, instanceId)

    expect(res.headers.location).toMatch(/error=blocked$/)
    expect(detail(instanceId).last_sign_in_failure).toBe('blocked')
    expect(revokeCalls()).toHaveLength(0)
  })

  it('records a sign-in cancelled on Mastodon, with nothing to revoke', async () => {
    const { instanceId } = await env.seedSession()
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null)

    await request(env.app).get(`/auth/callback?error=access_denied&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(detail(instanceId)).toMatchObject({ sign_in_failures: 1, last_sign_in_failure: 'oauth_cancelled' })
    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })

  it('records and revokes when the flow throws after the token exchange', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      env = await loadApp({ validateSignup: async () => { throw new Error('boom') } })
      const { instanceId } = await withExistingUser(env)
      env.db.setHomeSignupMode('invite_only')
      scriptMastodon('newcomer')

      const res = await callback(env, instanceId)

      expect(res.headers.location).toMatch(/error=oauth_failed$/)
      expect(detail(instanceId).last_sign_in_failure).toBe('oauth_failed')
      expect(revokeCalls()).toHaveLength(1)
    } finally {
      error.mockRestore()
    }
  })

  it('does not revoke when a link is refused: the person may be signing in in another tab', async () => {
    const { instanceId, appUserId } = await env.seedSession()
    scriptMastodon('alice')
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null, appUserId)

    const res = await request(env.app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.headers.location).toMatch(/error=link_session_changed$/)
    expect(detail(instanceId).last_sign_in_failure).toBe('link_session_changed')
    expect(revokeCalls()).toHaveLength(0)
  })

  it('does not count a declined permission upgrade as a failed sign-in', async () => {
    const { instanceId } = await env.seedSession()
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read admin:write', '/settings')

    const res = await request(env.app).get(`/auth/callback?error=access_denied&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.headers.location).toMatch(/oauth_cancelled/)
    expect(detail(instanceId)).toMatchObject({ sign_in_failures: 0, last_sign_in_failure: null })
  })

  it('records nothing for a sign-in that succeeds', async () => {
    const { instanceId } = await env.seedSession()
    scriptMastodon('alice')

    await callback(env, instanceId)

    expect(detail(instanceId)).toMatchObject({ sign_in_failures: 0, last_sign_in_failure: null })
    expect(revokeCalls()).toHaveLength(0)
  })
})

describe('GET /auth/callback — broken or forged callbacks', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  it('rejects a state that has a cookie but no pending sign-in, without calling Mastodon', async () => {
    await env.seedSession()
    const res = await request(env.app).get('/auth/callback?code=c&state=forged').set('Cookie', 'oauth_state_forged=1')

    expect(res.headers.location).toMatch(/error=oauth_state_invalid/)
    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })

  it('rejects a state that was already used', async () => {
    const { instanceId } = await env.seedSession()
    scriptMastodon('alice')
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null)
    await request(env.app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    const replay = await request(env.app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(replay.headers.location).toMatch(/error=oauth_state_invalid/)
  })

  it('sends a reload of a finished callback back to the app instead of showing an error', async () => {
    const { instanceId } = await env.seedSession()
    scriptMastodon('alice')
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null)
    const first = await request(env.app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)
    const marked = (first.headers['set-cookie'] as unknown as string[]).find(c => c.startsWith(`oauth_state_${state}=`))
    expect(marked).toMatch(new RegExp(`^oauth_state_${state}=used;`))

    const callsBefore = instanceFetchSpy.mock.calls.length
    const session = (first.headers['set-cookie'] as unknown as string[]).find(c => /^session=[^;]+/.test(c))!.split(';')[0]
    const reload = await request(env.app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=used; ${session}`)

    expect(reload.headers.location).not.toMatch(/error=/)
    expect(reload.headers.location).not.toMatch(/\/signin$/)
    expect(instanceFetchSpy.mock.calls.length).toBe(callsBefore)
  })

  it('sends a reload of a callback that signed nobody in back to sign-in, without an error', async () => {
    const res = await request(env.app).get('/auth/callback?code=c&state=s').set('Cookie', 'oauth_state_s=used')

    expect(res.headers.location).toMatch(/\/signin$/)
  })

  it('fails the sign-in when Mastodon will not confirm the account', async () => {
    const { instanceId } = await env.seedSession()
    scriptMastodon('alice', { verifyStatus: 401 })

    const res = await callback(env, instanceId)

    expect(res.headers.location).toMatch(/error=oauth_failed/)
    expect(sessionCookie(res)).toBeUndefined()
  })

  it('fails the sign-in when the instance was deleted mid-flow', async () => {
    const { instanceId } = await env.seedSession()
    scriptMastodon('alice')
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null)
    env.rawDb.pragma('foreign_keys = OFF')
    env.rawDb.prepare('DELETE FROM instances WHERE id = ?').run(instanceId)
    env.rawDb.pragma('foreign_keys = ON')

    const res = await request(env.app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.headers.location).toMatch(/error=oauth_failed/)
    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })
})

describe('rejectInstance hook — only new instances are refused', () => {
  beforeEach(() => { instanceFetchSpy.mockReset() })

  it('turns a new instance’s callback away without exchanging the code', async () => {
    let blocked = false
    const env = await loadApp({ rejectInstance: (host) => blocked && host === 'test.social' })
    const { instanceId } = await env.seedSession()
    scriptMastodon('alice')
    blocked = true

    const res = await callback(env, instanceId)

    expect(res.headers.location).toMatch(/\/signin\?error=instance_blocked$/)
    expect(sessionCookie(res)).toBeUndefined()
    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })

  it('never refuses an instance already set up: sign-in, callback and sessions carry on', async () => {
    const env = await loadApp({ multiTenant: true, rejectInstance: (host) => host === 'test.social' })
    const { instanceId, cookie } = await env.seedSession()
    env.db.markInstanceActivated(instanceId)
    scriptMastodon('alice')

    const start = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://test.social' })
    expect(start.body.error).not.toBe('instance_blocked')
    const res = await callback(env, instanceId)
    expect(res.headers.location).not.toMatch(/instance_blocked/)
    expect(sessionCookie(res)).toBeDefined()
    expect((await request(env.app).get('/auth/status').set('Cookie', cookie)).body.authenticated).toBe(true)
  })
})
