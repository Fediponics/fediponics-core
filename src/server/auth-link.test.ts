import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'
import { FULL_SCOPES } from './oauth-scopes.js'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')
// Lets POST /auth/link target a plain-http mock host without DNS/SSRF checks.
process.env.ALLOW_TEST_INSTANCE = 'http://mock.test'

// /auth/callback talks to Mastodon through instanceFetch (undici), which
// bypasses globalThis.fetch — mock the ssrf module directly.
const instanceFetchSpy = vi.fn(async (_url: string) => new Response('{}', { status: 200 }))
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
  return { app: buildTestApp({ multiTenant: true, ...hooks }), db, rawDb: db.default, seedSession }
}

type Env = Awaited<ReturnType<typeof loadApp>>

// Answers the token exchange, then verify_credentials as `username`.
function scriptMastodon(username: string) {
  let call = 0
  instanceFetchSpy.mockImplementation(async () => {
    call++
    if (call === 1) return new Response(JSON.stringify({ access_token: `tok-${username}`, token_type: 'Bearer', scope: 'read admin:read' }), { status: 200 })
    if (call === 2) return new Response(JSON.stringify({ username, display_name: username, role: { name: 'Admin', permissions: '1' } }), { status: 200 })
    return new Response('{}', { status: 200 })
  })
}

function insertInstance(env: Env, url: string): string {
  const id = crypto.randomUUID()
  env.rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret, registered_scope) VALUES (?, ?, ?, ?, ?)')
    .run(id, url, 'cid', 'csec', FULL_SCOPES)
  return id
}

function tokenFor(env: Env, instanceId: string, username: string) {
  return env.rawDb.prepare('SELECT id, app_user_id FROM tokens WHERE instance_id = ? AND username = ?')
    .get(instanceId, username) as { id: string; app_user_id: string } | undefined
}

function callback(env: Env, state: string, cookies: string[] = []) {
  return request(env.app)
    .get(`/auth/callback?code=fake&state=${state}`)
    .set('Cookie', [...cookies, `oauth_state_${state}=1`].join('; '))
}

describe('OAuth state is bound to the browser that started the flow', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  it('rejects a callback that lacks the state cookie, without consuming the state', async () => {
    const instanceId = insertInstance(env, 'https://a.social')
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read')

    const forged = await request(env.app).get(`/auth/callback?code=fake&state=${state}`)
    expect(forged.status).toBe(302)
    expect(forged.headers.location).toMatch(/\/signin\?error=oauth_state_invalid$/)
    expect(instanceFetchSpy).not.toHaveBeenCalled()

    // The legitimate browser can still finish its own flow.
    scriptMastodon('alice')
    const res = await callback(env, state)
    expect(res.status).toBe(302)
    expect(tokenFor(env, instanceId, 'alice')).toBeDefined()
  })

  it('sets an HttpOnly state cookie scoped to the callback on /auth/elevate', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/auth/elevate?return_to=/x').set('Cookie', cookie)
    expect(res.status).toBe(302)
    const state = new URL(res.headers.location).searchParams.get('state')
    const setCookie = ([] as string[]).concat(res.headers['set-cookie'] as unknown as string[])
    const stateCookie = setCookie.find(c => c.startsWith(`oauth_state_${state}=`))
    expect(stateCookie).toMatch(/HttpOnly/)
    expect(stateCookie).toMatch(/Path=\/auth\/callback/)
  })

  it.each(['cross-site', 'same-site'])('refuses /auth/elevate started from another site (Sec-Fetch-Site: %s)', async (site) => {
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app).get('/auth/elevate?return_to=/x').set('Cookie', cookie).set('Sec-Fetch-Site', site)
    expect(res.status).toBe(302)
    expect(res.headers.location).toMatch(/\/signin\?error=elevate_cross_site$/)
    expect(env.rawDb.prepare('SELECT 1 FROM pending_oauth_states WHERE instance_id = ?').get(instanceId)).toBeUndefined()
  })

  it.each(['same-origin', 'none'])('allows /auth/elevate from the app itself or a typed URL (Sec-Fetch-Site: %s)', async (site) => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/auth/elevate?return_to=/x').set('Cookie', cookie).set('Sec-Fetch-Site', site)
    expect(res.status).toBe(302)
    expect(res.headers.location).toContain('/oauth/authorize?')
  })
})

describe('OAuth failures return to the app instead of a text page', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  it('sends a sign-in cancelled on Mastodon back to /signin', async () => {
    const instanceId = insertInstance(env, 'https://a.social')
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read')
    const res = await request(env.app)
      .get(`/auth/callback?error=access_denied&state=${state}`)
      .set('Cookie', `oauth_state_${state}=1`)
    expect(res.status).toBe(302)
    expect(res.headers.location).toMatch(/\/signin\?error=oauth_cancelled$/)
    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })

  it('sends a cancelled elevation back to the page it started from', async () => {
    const instanceId = insertInstance(env, 'https://a.social')
    const state = env.db.createPendingOauthState(instanceId, FULL_SCOPES, '/a.social/bot_scanner?tab=x#top')
    const res = await request(env.app)
      .get(`/auth/callback?error=access_denied&state=${state}`)
      .set('Cookie', `oauth_state_${state}=1`)
    expect(res.headers.location).toMatch(/\/a\.social\/bot_scanner\?tab=x&auth_error=oauth_cancelled#top$/)
  })

  it('sends a failed token exchange back with oauth_failed', async () => {
    const instanceId = insertInstance(env, 'https://a.social')
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read')
    instanceFetchSpy.mockImplementation(async () => new Response('nope', { status: 400 }))
    const res = await callback(env, state)
    expect(res.headers.location).toMatch(/\/signin\?error=oauth_failed$/)
  })

  it('sends /auth/elevate without a session to /signin', async () => {
    const res = await request(env.app).get('/auth/elevate?return_to=/x')
    expect(res.status).toBe(302)
    expect(res.headers.location).toMatch(/\/signin\?error=session_expired$/)
  })
})

describe('a plain sign-in never links to the session already in the browser', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  // The account-takeover chain: an attacker gets a signed-in victim's
  // browser to complete an OAuth flow for the attacker's own Mastodon
  // account. Previously the callback re-parented the attacker's token onto
  // the victim's app user, letting the attacker /auth/switch into the
  // victim's instances.
  it("does not move an existing token onto the victim's app user", async () => {
    const victim = await env.seedSession({ instanceUrl: 'https://victim.social' })
    const evilId = insertInstance(env, 'https://evil.social')
    const attacker = await env.seedSession({ instanceUrl: 'https://evil2.social' })
    env.rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, app_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), evilId, 'x', 'Bearer', 'read admin:read', 'mallory', attacker.appUserId)

    scriptMastodon('mallory')
    const state = env.db.createPendingOauthState(evilId, 'read admin:read')
    const res = await callback(env, state, [victim.cookie])

    expect(res.status).toBe(302)
    expect(tokenFor(env, evilId, 'mallory')?.app_user_id).toBe(attacker.appUserId)
  })

  it("does not attach a brand-new token to the victim's app user", async () => {
    const victim = await env.seedSession({ instanceUrl: 'https://victim.social' })
    const evilId = insertInstance(env, 'https://evil.social')

    scriptMastodon('mallory')
    const state = env.db.createPendingOauthState(evilId, 'read admin:read')
    await callback(env, state, [victim.cookie])

    const token = tokenFor(env, evilId, 'mallory')
    expect(token).toBeDefined()
    expect(token!.app_user_id).not.toBe(victim.appUserId)
  })
})

describe('POST /auth/link — explicit instance linking', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  it('requires the CSRF header', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).post('/auth/link').set('Cookie', cookie).send({ instance: 'http://mock.test' })
    expect(res.status).toBe(403)
  })

  it('requires a session', async () => {
    const res = await request(env.app).post('/auth/link').set('x-requested-with', 'test').send({ instance: 'http://mock.test' })
    expect(res.status).toBe(401)
  })

  it('links the new account to the requesting app user', async () => {
    const user = await env.seedSession({ instanceUrl: 'https://home.social' })
    const mockId = insertInstance(env, 'http://mock.test')

    const start = await request(env.app)
      .post('/auth/link')
      .set('Cookie', user.cookie)
      .set('x-requested-with', 'test')
      .send({ instance: 'http://mock.test' })
    expect(start.status).toBe(200)
    const state = new URL(start.body.url).searchParams.get('state')!
    expect(([] as string[]).concat(start.headers['set-cookie'] as unknown as string[]).join(';')).toContain(`oauth_state_${state}=1`)

    scriptMastodon('alice')
    const res = await callback(env, state, [user.cookie])
    expect(res.status).toBe(302)
    expect(tokenFor(env, mockId, 'alice')?.app_user_id).toBe(user.appUserId)
  })

  it('refuses to link when the session changed before the callback', async () => {
    const user = await env.seedSession({ instanceUrl: 'https://home.social' })
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    const mockId = insertInstance(env, 'http://mock.test')

    const start = await request(env.app)
      .post('/auth/link')
      .set('Cookie', user.cookie)
      .set('x-requested-with', 'test')
      .send({ instance: 'http://mock.test' })
    const state = new URL(start.body.url).searchParams.get('state')!

    scriptMastodon('alice')
    const res = await callback(env, state, [other.cookie])
    expect(res.status).toBe(302)
    expect(res.headers.location).toContain('error=link_session_changed')
    expect(tokenFor(env, mockId, 'alice')).toBeUndefined()
  })
})

describe('automatic ownership is only for the first user ever', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  function roleOf(appUserId: string) {
    return (env.rawDb.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(appUserId) as { role: string } | undefined)?.role
  }

  it('makes the very first sign-in the owner', async () => {
    const instanceId = insertInstance(env, 'https://a.social')
    scriptMastodon('first')
    await callback(env, env.db.createPendingOauthState(instanceId, 'read admin:read'))
    expect(roleOf(tokenFor(env, instanceId, 'first')!.app_user_id)).toBe('owner')
  })

  it('does not hand ownership to the next signup once the owner row has gone missing', async () => {
    const instanceId = insertInstance(env, 'https://a.social')
    scriptMastodon('first')
    await callback(env, env.db.createPendingOauthState(instanceId, 'read admin:read'))
    const firstAppUser = tokenFor(env, instanceId, 'first')!.app_user_id
    // e.g. the owner disconnected their last instance
    env.rawDb.prepare('DELETE FROM app_user_roles WHERE app_user_id = ?').run(firstAppUser)

    scriptMastodon('second')
    await callback(env, env.db.createPendingOauthState(instanceId, 'read admin:read'))
    expect(roleOf(tokenFor(env, instanceId, 'second')!.app_user_id)).toBe('user')
  })

  // Two first-ever sign-ins racing on a fresh install both create their
  // app_users row before either checks. Exactly one must come out owner —
  // not both, and not neither.
  it('picks exactly one first user even when rows share a created_at second', async () => {
    const a = await env.db.createAppUser()
    const b = await env.db.createAppUser()
    env.rawDb.prepare('UPDATE app_users SET created_at = 1700000000').run()
    expect(env.db.isFirstAppUser(a)).toBe(true)
    expect(env.db.isFirstAppUser(b)).toBe(false)
  })

  it('lets the first user reclaim ownership after losing it, but nobody else', async () => {
    const first = await env.seedSession({ instanceUrl: 'https://first.social' })
    const second = await env.seedSession({ instanceUrl: 'https://second.social' })
    const claim = (cookie: string) => request(env.app)
      .post('/api/app/claim-owner').set('Cookie', cookie).set('x-requested-with', 'test').send({})

    expect((await claim(second.cookie)).status).toBe(403)
    expect((await claim(first.cookie)).status).toBe(200)
    expect(roleOf(first.appUserId)).toBe('owner')
  })

  it('refuses POST /api/app/claim-owner when another user has ever signed in', async () => {
    await env.seedSession({ instanceUrl: 'https://first.social' })
    const second = await env.seedSession({ instanceUrl: 'https://second.social' })
    const res = await request(env.app)
      .post('/api/app/claim-owner')
      .set('Cookie', second.cookie)
      .set('x-requested-with', 'test')
      .send({})
    expect(res.status).toBe(403)
    expect(roleOf(second.appUserId)).toBeUndefined()
  })
})

describe('a never-before-seen instance linked by an existing user', () => {
  const onNewInstanceLinked = vi.fn()
  let env: Env
  beforeEach(async () => {
    onNewInstanceLinked.mockReset()
    env = await loadApp({ onNewInstanceLinked })
    instanceFetchSpy.mockReset()
  })

  async function link(cookie: string): Promise<string> {
    const start = await request(env.app).post('/auth/link').set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ instance: 'http://mock.test' })
    return new URL(start.body.url).searchParams.get('state')!
  }
  const activatedAt = (id: string) =>
    (env.rawDb.prepare('SELECT activated_at FROM instances WHERE id = ?').get(id) as { activated_at: number | null }).activated_at

  it('runs the hook once, then marks the instance activated', async () => {
    const user = await env.seedSession({ instanceUrl: 'https://home.social' })
    const mockId = insertInstance(env, 'http://mock.test')
    scriptMastodon('alice')
    expect((await callback(env, await link(user.cookie), [user.cookie])).status).toBe(302)
    expect(onNewInstanceLinked).toHaveBeenCalledWith(mockId)
    expect(activatedAt(mockId)).not.toBeNull()

    scriptMastodon('bob')
    await callback(env, await link(user.cookie), [user.cookie])
    expect(onNewInstanceLinked).toHaveBeenCalledTimes(1)
  })

  it('skips the hook for an instance someone already signed in to', async () => {
    const user = await env.seedSession({ instanceUrl: 'https://home.social' })
    const mockId = insertInstance(env, 'http://mock.test')
    env.rawDb.prepare('UPDATE instances SET activated_at = 1 WHERE id = ?').run(mockId)
    scriptMastodon('alice')
    await callback(env, await link(user.cookie), [user.cookie])
    expect(onNewInstanceLinked).not.toHaveBeenCalled()
  })

  it('skips the hook for a plain sign-in, which went through the signup gate', async () => {
    const mockId = insertInstance(env, 'http://mock.test')
    const state = env.db.createPendingOauthState(mockId, 'read admin:read')
    scriptMastodon('alice')
    await callback(env, state)
    expect(onNewInstanceLinked).not.toHaveBeenCalled()
    expect(activatedAt(mockId)).not.toBeNull()
  })

  it('aborts the sign-in, leaving the instance unactivated, when the hook fails', async () => {
    onNewInstanceLinked.mockRejectedValueOnce(new Error('billing down'))
    const user = await env.seedSession({ instanceUrl: 'https://home.social' })
    const mockId = insertInstance(env, 'http://mock.test')
    scriptMastodon('alice')
    const res = await callback(env, await link(user.cookie), [user.cookie])
    expect(res.headers.location).toMatch(/\/signin\?error=oauth_failed$/)
    expect(tokenFor(env, mockId, 'alice')).toBeUndefined()
    expect(activatedAt(mockId)).toBeNull()
  })
})

// An instance row can date from a sign-in nobody finished. The first real
// sign-in moves its signal baseline to that day's defaults, once.
describe('first sign-in resets an untouched signal baseline', () => {
  let env: Env
  beforeEach(async () => {
    env = await loadApp()
    instanceFetchSpy.mockReset()
  })

  async function link(cookie: string): Promise<string> {
    const start = await request(env.app).post('/auth/link').set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ instance: 'http://mock.test' })
    return new URL(start.body.url).searchParams.get('state')!
  }
  const baseline = (id: string) =>
    JSON.parse((env.rawDb.prepare('SELECT signal_baseline FROM bot_scanner_config WHERE instance_id = ?').get(id) as { signal_baseline: string }).signal_baseline)
  const setOlderBaseline = async (id: string) => {
    const { DEFAULT_USERNAME_SIGNALS } = await import('../shared/scanner-signal-configs.js')
    const { hex: _hex, ...older } = DEFAULT_USERNAME_SIGNALS
    env.rawDb.prepare(`INSERT INTO bot_scanner_config (instance_id, signal_baseline) VALUES (?, ?)
      ON CONFLICT (instance_id) DO UPDATE SET signal_baseline = excluded.signal_baseline`).run(id, JSON.stringify({ username_signals: older }))
  }

  it('resets on the first sign-in, and not on a later one', async () => {
    const user = await env.seedSession({ instanceUrl: 'https://home.social' })
    const mockId = insertInstance(env, 'http://mock.test')
    await setOlderBaseline(mockId)

    scriptMastodon('alice')
    expect((await callback(env, await link(user.cookie), [user.cookie])).status).toBe(302)
    expect(baseline(mockId).username_signals.hex).toEqual({ enabled: true, score: 30 })

    await setOlderBaseline(mockId)
    scriptMastodon('bob')
    await callback(env, await link(user.cookie), [user.cookie])
    expect(baseline(mockId).username_signals.hex).toBeUndefined()
  })

  it('a failing activation hook does not block the sign-in or the reset', async () => {
    const { addInstanceActivatedHook } = await import('./instance-hooks.js')
    const hook = vi.fn(() => { throw new Error('boom') })
    addInstanceActivatedHook(hook)
    const user = await env.seedSession({ instanceUrl: 'https://home.social' })
    const mockId = insertInstance(env, 'http://mock.test')
    await setOlderBaseline(mockId)

    scriptMastodon('alice')
    expect((await callback(env, await link(user.cookie), [user.cookie])).status).toBe(302)
    expect(hook).toHaveBeenCalledWith(mockId, { linked: true })
    expect(tokenFor(env, mockId, 'alice')).toBeDefined()
    expect(baseline(mockId).username_signals.hex).toEqual({ enabled: true, score: 30 })
  })
})

describe('the onSignedIn hook', () => {
  const onSignedIn = vi.fn()
  let env: Env
  beforeEach(async () => {
    onSignedIn.mockReset()
    env = await loadApp({ onSignedIn })
    instanceFetchSpy.mockReset()
  })

  it('runs with the app user for a sign-in from the sign-in page', async () => {
    const instanceId = insertInstance(env, 'https://a.social')
    scriptMastodon('alice')
    await callback(env, env.db.createPendingOauthState(instanceId, 'read admin:read'))
    expect(onSignedIn).toHaveBeenCalledExactlyOnceWith(tokenFor(env, instanceId, 'alice')!.app_user_id, { newUser: true })
  })

  it('reports an existing user signing in again as not new', async () => {
    const instanceId = insertInstance(env, 'https://a.social')
    scriptMastodon('alice')
    await callback(env, env.db.createPendingOauthState(instanceId, 'read admin:read'))
    onSignedIn.mockReset()

    scriptMastodon('alice')
    await callback(env, env.db.createPendingOauthState(instanceId, 'read admin:read'))
    expect(onSignedIn).toHaveBeenCalledExactlyOnceWith(tokenFor(env, instanceId, 'alice')!.app_user_id, { newUser: false })
  })

  it('runs for a new user signing in while the browser still holds someone else\'s session', async () => {
    const other = await env.seedSession({ instanceUrl: 'https://home.social' })
    const instanceId = insertInstance(env, 'https://a.social')
    scriptMastodon('alice')
    await callback(env, env.db.createPendingOauthState(instanceId, 'read admin:read'), [other.cookie])
    expect(onSignedIn).toHaveBeenCalledExactlyOnceWith(tokenFor(env, instanceId, 'alice')!.app_user_id, { newUser: true })
  })

  it('is skipped for an elevation, which re-consents an existing sign-in', async () => {
    const instanceId = insertInstance(env, 'https://a.social')
    scriptMastodon('alice')
    await callback(env, env.db.createPendingOauthState(instanceId, 'read admin:read admin:write', '/settings'))
    expect(onSignedIn).not.toHaveBeenCalled()
  })

  it('is skipped when linking an instance', async () => {
    const user = await env.seedSession({ instanceUrl: 'https://home.social' })
    insertInstance(env, 'http://mock.test')
    const start = await request(env.app).post('/auth/link').set('Cookie', user.cookie).set('x-requested-with', 'test')
      .send({ instance: 'http://mock.test' })
    scriptMastodon('alice')
    await callback(env, new URL(start.body.url).searchParams.get('state')!, [user.cookie])
    expect(onSignedIn).not.toHaveBeenCalled()
  })

  it('does not block the sign-in when it throws', async () => {
    onSignedIn.mockRejectedValue(new Error('boom'))
    const instanceId = insertInstance(env, 'https://a.social')
    scriptMastodon('alice')
    const res = await callback(env, env.db.createPendingOauthState(instanceId, 'read admin:read'))
    expect(res.status).toBe(302)
    expect(res.headers.location).not.toMatch(/error=/)
  })
})

describe('abandoned instance registrations', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  it('are swept when a later flow starts; activated or recent ones are kept', async () => {
    const insertAged = (url: string, activated: boolean) => {
      const id = insertInstance(env, url)
      env.rawDb.prepare('UPDATE instances SET created_at = ?, activated_at = ? WHERE id = ?')
        .run(1, activated ? 1 : null, id)
      return id
    }
    const abandoned = insertAged('https://gone.social', false)
    const activated = insertAged('https://kept.social', true)
    const recent = insertInstance(env, 'https://new.social')
    insertInstance(env, 'http://mock.test')

    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'http://mock.test' })
    expect(res.status).toBe(200)
    const exists = (id: string) => env.rawDb.prepare('SELECT 1 FROM instances WHERE id = ?').get(id) !== undefined
    expect(exists(abandoned)).toBe(false)
    expect(exists(activated)).toBe(true)
    expect(exists(recent)).toBe(true)
  })

  it('keeps one whose staff were turned away, even after a later failure anyone could cause', async () => {
    const aged = (url: string, ...failures: string[]) => {
      const id = insertInstance(env, url)
      env.rawDb.prepare('UPDATE instances SET created_at = 1, activated_at = NULL WHERE id = ?').run(id)
      for (const failure of failures) env.db.recordSignInFailure(id, failure)
      return id
    }
    const uninvited = aged('https://uninvited.social', 'invite_required', 'oauth_cancelled')
    const closed = aged('https://closed.social', 'signup_closed')
    const cancelled = aged('https://cancelled.social', 'oauth_cancelled')
    insertInstance(env, 'http://mock.test')

    await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'http://mock.test' })
    const exists = (id: string) => env.rawDb.prepare('SELECT 1 FROM instances WHERE id = ?').get(id) !== undefined
    expect(exists(uninvited)).toBe(true)
    expect(exists(closed)).toBe(true)
    expect(exists(cancelled)).toBe(false)
    expect(env.db.getInstanceDetail(uninvited)).toMatchObject({ last_sign_in_failure: 'oauth_cancelled', turned_away_reason: 'invite_required' })
  })

  it('records when a sign-in starts', async () => {
    const id = insertInstance(env, 'http://mock.test')
    await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'http://mock.test' })
    expect(env.db.getInstanceDetail(id)?.sign_in_started_at).toEqual(expect.any(Number))
  })

  it('does not sweep the abandoned instance a new flow is starting on', async () => {
    const id = insertInstance(env, 'http://mock.test')
    env.rawDb.prepare('UPDATE instances SET created_at = 1, activated_at = NULL WHERE id = ?').run(id)
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'http://mock.test' })
    expect(res.status).toBe(200)
    expect(env.rawDb.prepare('SELECT 1 FROM pending_oauth_states WHERE instance_id = ?').get(id)).toBeDefined()
  })
})

describe('sign-in against a non-Mastodon server', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp() })

  function scriptServer(software: string | null, appsStatus = 404) {
    instanceFetchSpy.mockClear()
    instanceFetchSpy.mockImplementation(async (url: string) => {
      if (url.endsWith('/api/v1/apps')) return new Response('', { status: appsStatus })
      if (software == null) return new Response('Not Found', { status: 404 })
      if (url.endsWith('/.well-known/nodeinfo')) {
        return new Response(JSON.stringify({ links: [{ rel: 'http://nodeinfo.diaspora.software/ns/schema/2.1', href: 'http://mock.test/nodeinfo/2.1' }] }))
      }
      return new Response(JSON.stringify({ software: { name: software } }))
    })
  }

  function login() {
    return request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'mock.test' })
  }

  it('reports unsupported_platform with the software name and stores nothing', async () => {
    scriptServer('misskey')
    const res = await login()
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'unsupported_platform', software: 'misskey' })
    expect(env.rawDb.prepare('SELECT id FROM instances').all()).toEqual([])
  })

  it('keeps the retryable registration error on a transient failure, whatever the software', async () => {
    scriptServer('kmyblue', 503)
    const res = await login()
    expect(res.status).toBe(502)
    expect(res.body.error).toMatch(/Failed to register app/)
    expect(instanceFetchSpy.mock.calls.some(([url]) => url.includes('nodeinfo'))).toBe(false)
  })

  it('keeps the generic registration error when nodeinfo is unavailable', async () => {
    scriptServer(null)
    const res = await login()
    expect(res.status).toBe(502)
    expect(res.body.error).toMatch(/Failed to register app/)
  })

  it('keeps the generic registration error for a Mastodon server', async () => {
    scriptServer('mastodon')
    const res = await login()
    expect(res.status).toBe(502)
    expect(res.body.error).toMatch(/Failed to register app/)
  })
})

describe("re-registering an instance's OAuth app", () => {
  let env: Env
  beforeEach(async () => { env = await loadApp() })

  const appsAnswer = (res: () => Response) => {
    instanceFetchSpy.mockClear()
    instanceFetchSpy.mockImplementation(async (url: string) => url.endsWith('/api/v1/apps') ? res() : new Response('{}', { status: 200 }))
  }
  const instanceRow = (id: string) => env.rawDb.prepare('SELECT client_id, prev_client_id, registered_scope FROM instances WHERE id = ?')
    .get(id) as { client_id: string; prev_client_id: string | null; registered_scope: string }

  it('registers a new app when the stored one has old scopes, keeping the old one to revoke its tokens', async () => {
    const id = insertInstance(env, 'http://mock.test')
    env.rawDb.prepare("UPDATE instances SET registered_scope = 'read' WHERE id = ?").run(id)
    appsAnswer(() => new Response(JSON.stringify({ client_id: 'cid-2', client_secret: 'csec-2' }), { status: 200 }))

    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'http://mock.test' })
    expect(res.status).toBe(200)
    expect(new URL(res.body.url).searchParams.get('client_id')).toBe('cid-2')
    expect(instanceRow(id)).toEqual({ client_id: 'cid-2', prev_client_id: 'cid', registered_scope: FULL_SCOPES })
  })

  it('sends elevation back with an error when the app has to be re-registered and the instance is down', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.rawDb.prepare("UPDATE instances SET registered_scope = 'read' WHERE id = ?").run(instanceId)
    appsAnswer(() => new Response('', { status: 503 }))

    const res = await request(env.app).get('/auth/elevate?return_to=/settings').set('Cookie', cookie)
    expect(res.status).toBe(302)
    expect(res.headers.location).toMatch(/\/settings\?.*error=instance_unreachable/)
    expect(env.rawDb.prepare('SELECT 1 FROM pending_oauth_states WHERE instance_id = ?').get(instanceId)).toBeUndefined()
  })
})
