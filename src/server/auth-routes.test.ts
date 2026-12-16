import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import dns from 'dns'
import dnsPromises from 'dns/promises'
import { FULL_SCOPES } from './oauth-scopes.js'

process.env.DB_PATH = ':memory:'

async function loadApp(hooks: import('./create-app.js').CoreAppHooks = {}) {
  vi.resetModules()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(hooks), db, seedSession }
}

describe('POST /auth/logout', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  // Logout erases the credential but keeps the row (see signOutToken).
  const storedCredential = async (tokenId: string) => {
    const rawDb = (await import('./db/index.js')).default
    return (rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').get(tokenId) as { access_token: string } | undefined)?.access_token
  }

  it('with ephemeral_token_mode=true: erases the token AND deletes its sessions', async () => {
    const { cookie, instanceId, tokenId, sessionId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })

    const res = await request(env.app)
      .post('/auth/logout')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(200)

    const rawDb = (await import('./db/index.js')).default
    expect(await storedCredential(tokenId)).toBe(env.db.ERASED_CREDENTIAL)
    expect(rawDb.prepare('SELECT id FROM sessions WHERE id = ?').get((await import('./db/index.js')).hashSessionId(sessionId))).toBeUndefined()
    expect(await env.db.getSessionById(sessionId)).toBeNull()
  })

  it('with ephemeral_token_mode=false and the token unpinned: erases the token too, not just the session', async () => {
    const { cookie, tokenId, sessionId } = await env.seedSession()
    // ephemeral_token_mode default is false, and seedSession's token isn't
    // pinned anywhere — nothing depends on it, so logout cleans it up.

    const res = await request(env.app)
      .post('/auth/logout')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(200)

    const rawDb = (await import('./db/index.js')).default
    expect(await storedCredential(tokenId)).toBe(env.db.ERASED_CREDENTIAL)
    expect(rawDb.prepare('SELECT id FROM sessions WHERE id = ?').get((await import('./db/index.js')).hashSessionId(sessionId))).toBeUndefined()
  })

  it('with ephemeral_token_mode=false and the token pinned for the bot scanner: preserves the token, deletes only the session', async () => {
    const { cookie, instanceId, tokenId, sessionId } = await env.seedSession()
    env.db.setScannerPreferredToken(instanceId, tokenId)
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare("UPDATE tokens SET display_name = 'Alice', role = 'Admin' WHERE id = ?").run(tokenId)

    const res = await request(env.app)
      .post('/auth/logout')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(200)

    expect(await storedCredential(tokenId)).toBe('access-token-value')
    expect(rawDb.prepare('SELECT id FROM sessions WHERE id = ?').get((await import('./db/index.js')).hashSessionId(sessionId))).toBeUndefined()
    // The Privacy Policy: signing out always drops the display name and role.
    expect(rawDb.prepare('SELECT display_name, role FROM tokens WHERE id = ?').get(tokenId)).toEqual({ display_name: null, role: null })
  })

  it('with ephemeral_token_mode=false and the token pinned for onboarding: preserves the token', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    await env.db.setOnboardingPreferredToken(instanceId, tokenId)

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenId)).toBeDefined()
  })

  it('with ephemeral_token_mode=false, scanner enabled, and no explicit pin: still preserves the token (unpinned "latest" fallback)', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { enabled: true })

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenId)).toBeDefined()
  })

  it('does not stop a live scan when the departing (unused) token is not the one actually running it', async () => {
    // Two admins on one instance: B's token is pinned and runs the
    // scanner; A's is unused. A signing out should delete A's token
    // without touching B's already-running scheduled scan.
    const a = await env.seedSession({ instanceUrl: 'https://multi-admin.social' })
    const rawDb = (await import('./db/index.js')).default
    const bToken = globalThis.crypto.randomUUID()
    rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(bToken, a.instanceId, 'admin-b-token', 'Bearer', 'admin:read admin:write', Math.floor(Date.now() / 1000) + 1000)
    env.db.setScannerPreferredToken(a.instanceId, bToken)
    const bSession = await env.db.createSession(bToken)

    // Turn the scanner on for real (via the route, so startScanner runs)
    // using B's pinned token.
    const enableRes = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', `session=${bSession}`)
      .set('x-requested-with', 'test')
      .send({ enabled: true })
    expect(enableRes.status).toBe(200)

    const { getState } = await import('./scanner-state.js')
    expect(getState(a.instanceId).timer).not.toBeNull()

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')

    // A's unused token is erased, but B's scan is still scheduled.
    expect(await storedCredential(a.tokenId)).toBe(env.db.ERASED_CREDENTIAL)
    expect(getState(a.instanceId).timer).not.toBeNull()

    const { stopScanner } = await import('./scanner.js')
    stopScanner(a.instanceId)
  })

  it('preserves OTHER tokens on the same instance when ephemeral logout fires', async () => {
    // Two admins of the same instance: A logs out (ephemeral), B keeps their token.
    const a = await env.seedSession({ instanceUrl: 'https://shared.social' })
    env.db.updateScannerConfig(a.instanceId, { ephemeral_token_mode: true })

    const rawDb = (await import('./db/index.js')).default
    const bToken = globalThis.crypto.randomUUID()
    rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)')
      .run(bToken, a.instanceId, 'admin-b-token', 'Bearer', 'admin:read admin:write')
    const bSession = await env.db.createSession(bToken)

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')

    expect(await storedCredential(a.tokenId)).toBe(env.db.ERASED_CREDENTIAL)
    expect(await storedCredential(bToken)).toBe('admin-b-token')
    expect(await env.db.getSessionById(bSession)).not.toBeNull()
  })

  // Two linked instances in one browser, plus a second device. Both tokens pinned.
  async function linkedInstancesOnTwoDevices() {
    const rawDb = (await import('./db/index.js')).default
    const a = await env.seedSession({ instanceUrl: 'https://instanceA.social' })
    env.db.setScannerPreferredToken(a.instanceId, a.tokenId)
    const instB = globalThis.crypto.randomUUID()
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(instB, 'https://instanceB.social', 'cidB', 'csecB')
    const tokenB = globalThis.crypto.randomUUID()
    rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, app_user_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(tokenB, instB, 'tok-b', 'Bearer', 'admin:read', a.appUserId)
    env.db.setScannerPreferredToken(instB, tokenB)
    const sameBrowserB = await env.db.createSession(tokenB, await env.db.getSessionBrowserId(a.sessionId))
    const otherDevice = await env.db.createSession(a.tokenId)
    return { rawDb, a, tokenB, sameBrowserB, otherDevice }
  }

  it("signs out this browser's sessions for every linked instance, but not another device", async () => {
    const { rawDb, a, tokenB, sameBrowserB, otherDevice } = await linkedInstancesOnTwoDevices()

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')

    expect(await env.db.getSessionById(a.sessionId)).toBeNull()
    expect(await env.db.getSessionById(sameBrowserB)).toBeNull()
    expect(await env.db.getSessionById(otherDevice)).not.toBeNull()
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(a.tokenId)).toBeDefined()
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenB)).toBeDefined()
  })

  it('signs out every device with everywhere: true', async () => {
    const { a, sameBrowserB, otherDevice } = await linkedInstancesOnTwoDevices()

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')
      .send({ everywhere: true })

    expect(await env.db.getSessionById(a.sessionId)).toBeNull()
    expect(await env.db.getSessionById(sameBrowserB)).toBeNull()
    expect(await env.db.getSessionById(otherDevice)).toBeNull()
  })

  it('does not sweep sessions belonging to a different app user', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://userA.social' })
    const b = await env.seedSession({ instanceUrl: 'https://userB.social' })

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')

    // A's session is gone, B's is untouched
    expect(await env.db.getSessionById(a.sessionId)).toBeNull()
    expect(await env.db.getSessionById(b.sessionId)).not.toBeNull()
  })

  it('keeps an unused token while another device is signed in with it, and erases it after the last sign-out', async () => {
    const a = await env.seedSession()
    const otherDevice = await env.db.createSession(a.tokenId)

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')
    expect(await storedCredential(a.tokenId)).not.toBe(env.db.ERASED_CREDENTIAL)
    expect(await env.db.getSessionById(otherDevice)).not.toBeNull()

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', `session=${otherDevice}`)
      .set('x-requested-with', 'test')
    expect(await storedCredential(a.tokenId)).toBe(env.db.ERASED_CREDENTIAL)
  })

  it('still erases the token, signing out other devices, in ephemeral mode', async () => {
    const a = await env.seedSession()
    env.db.updateScannerConfig(a.instanceId, { ephemeral_token_mode: true })
    const otherDevice = await env.db.createSession(a.tokenId)

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')
    expect(await storedCredential(a.tokenId)).toBe(env.db.ERASED_CREDENTIAL)
    expect(await env.db.getSessionById(otherDevice)).toBeNull()
  })

  it('returns 200 even when called without a session cookie (no-op)', async () => {
    const res = await request(env.app)
      .post('/auth/logout')
      .set('x-requested-with', 'test')
    expect(res.status).toBe(200)
  })
})

describe('/auth/browsers', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('lists where this person is signed in and signs out another device, but not this one', async () => {
    const a = await env.seedSession()
    const otherDevice = await env.db.createSession(a.tokenId)
    const someoneElse = await env.seedSession({ instanceUrl: 'https://other.social' })

    const list = await request(env.app).get('/auth/browsers').set('Cookie', a.cookie)
    expect(list.status).toBe(200)
    const browsers = list.body.browsers as { id: string; current: boolean }[]
    expect(browsers.map(b => b.current)).toEqual([true, false])

    const self = await request(env.app).delete(`/auth/browsers/${browsers[0].id}`).set('Cookie', a.cookie).set('x-requested-with', 'test')
    expect(self.status).toBe(400)

    const other = await request(env.app).delete(`/auth/browsers/${browsers[1].id}`).set('Cookie', a.cookie).set('x-requested-with', 'test')
    expect(other.status).toBe(200)
    expect(await env.db.getSessionById(otherDevice)).toBeNull()
    expect(await env.db.getSessionById(a.sessionId)).not.toBeNull()
    expect(await env.db.getSessionById(someoneElse.sessionId)).not.toBeNull()
  })

  it("settles the other device's tokens: an ephemeral linked instance's token is erased", async () => {
    const rawDb = (await import('./db/index.js')).default
    const a = await env.seedSession({ instanceUrl: 'https://a.social' })
    env.db.setScannerPreferredToken(a.instanceId, a.tokenId)
    const b = await env.seedSession({ instanceUrl: 'https://b.social', appUserId: a.appUserId })
    env.db.updateScannerConfig(b.instanceId, { ephemeral_token_mode: true })
    // b's seeded session is the other device, signed in only to instance B.
    const list = await request(env.app).get('/auth/browsers').set('Cookie', a.cookie)
    const other = (list.body.browsers as { id: string; current: boolean }[]).find(x => !x.current)!

    await request(env.app).delete(`/auth/browsers/${other.id}`).set('Cookie', a.cookie).set('x-requested-with', 'test')

    const stored = (id: string) => (rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').get(id) as { access_token: string }).access_token
    expect(stored(b.tokenId)).toBe(env.db.ERASED_CREDENTIAL)
    expect(stored(a.tokenId)).not.toBe(env.db.ERASED_CREDENTIAL)
  })

  it("in ephemeral mode, keeps the token the asking device is signed in with", async () => {
    const a = await env.seedSession()
    env.db.updateScannerConfig(a.instanceId, { ephemeral_token_mode: true })
    const otherDevice = await env.db.createSession(a.tokenId)
    const list = await request(env.app).get('/auth/browsers').set('Cookie', a.cookie)
    expect(list.body.ephemeral_instances).toEqual(['https://test.social'])
    const other = (list.body.browsers as { id: string; current: boolean }[]).find(x => !x.current)!

    await request(env.app).delete(`/auth/browsers/${other.id}`).set('Cookie', a.cookie).set('x-requested-with', 'test')

    expect(await env.db.getSessionById(otherDevice)).toBeNull()
    expect(await env.db.getSessionById(a.sessionId)).not.toBeNull()
  })

  it("in ephemeral mode, keeps the asking device's tokens on its other instances too", async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.social' })
    const b = await env.seedSession({ instanceUrl: 'https://b.social', appUserId: a.appUserId })
    env.db.updateScannerConfig(b.instanceId, { ephemeral_token_mode: true })
    // This device is on A and B; b's seeded session is the phone, also on both.
    const laptopOnB = await env.db.createSession(b.tokenId, await env.db.getSessionBrowserId(a.sessionId))
    await env.db.createSession(a.tokenId, await env.db.getSessionBrowserId(b.sessionId))
    const list = await request(env.app).get('/auth/browsers').set('Cookie', a.cookie)
    expect(list.body.ephemeral_instances).toEqual(['https://b.social'])
    const phone = (list.body.browsers as { id: string; current: boolean }[]).find(x => !x.current)!

    await request(env.app).delete(`/auth/browsers/${phone.id}`).set('Cookie', a.cookie).set('x-requested-with', 'test')

    expect(await env.db.getSessionById(b.sessionId)).toBeNull()
    expect(await env.db.getSessionById(laptopOnB)).not.toBeNull()
  })

  it('needs a session', async () => {
    expect((await request(env.app).get('/auth/browsers')).status).toBe(401)
  })
})

describe('GET /auth/status', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('says a dead session cookie was signed out, without clearing it', async () => {
    const a = await env.seedSession()
    await env.db.deleteSessionById(a.sessionId, 'test', 'test')
    const res = await request(env.app).get('/auth/status').set('Cookie', a.cookie)
    expect(res.body).toEqual({ authenticated: false, signed_out: true })
    expect(String(res.headers['set-cookie'] ?? '')).not.toMatch(/session=;/)
  })

  it('says nothing of a sign-out for a session that merely expired', async () => {
    const a = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE sessions SET last_used_at = 0 WHERE id = ?').run(env.db.hashSessionId(a.sessionId))
    const res = await request(env.app).get('/auth/status').set('Cookie', a.cookie)
    expect(res.body).toEqual({ authenticated: false })
  })

  it('says signed out once an expired session is later deleted', async () => {
    const a = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE sessions SET last_used_at = 0 WHERE id = ?').run(env.db.hashSessionId(a.sessionId))
    expect((await request(env.app).get('/auth/status').set('Cookie', a.cookie)).body).toEqual({ authenticated: false })
    await env.db.deleteSessionById(a.sessionId, 'test', 'test')
    expect((await request(env.app).get('/auth/status').set('Cookie', a.cookie)).body).toEqual({ authenticated: false, signed_out: true })
  })

  it('says nothing of a sign-out when no cookie was sent', async () => {
    const res = await request(env.app).get('/auth/status')
    expect(res.body).toEqual({ authenticated: false })
  })
})

describe('POST /auth/login — SSRF guards on user-supplied instance hostname', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  // Multi-tenant mode so arbitrary hostnames reach the SSRF guards rather than
  // being rejected first by the single-instance lock.
  beforeEach(async () => { env = await loadApp({ multiTenant: true }) })
  afterEach(() => vi.restoreAllMocks())

  it('returns 400 when the supplied hostname resolves to a private IP (pre-flight blocked)', async () => {
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '10.0.0.5', family: 4 }] as unknown as dns.LookupAddress,
    )

    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://internal.test' })

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Invalid instance URL' })

    // No instance row should have been created.
    const rawDb = (await import('./db/index.js')).default
    const row = rawDb.prepare('SELECT id FROM instances WHERE instance_url = ?').get('https://internal.test')
    expect(row).toBeUndefined()
  })

  it('rejects DNS rebinding: pre-flight sees a public IP, connect-time sees a private IP', async () => {
    // assertPublicHostname uses dns/promises — return a public IP so we get past it.
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '93.184.216.34', family: 4 }] as unknown as dns.LookupAddress,
    )
    // The hardened undici Agent uses dns.lookup (callback) — flip it to 127.0.0.1
    // so the actual /api/v1/apps POST refuses to connect.
    vi.spyOn(dns, 'lookup').mockImplementation(
      ((_h: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
        if (opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }])
        else cb(null, '127.0.0.1', 4)
      }) as unknown as typeof dns.lookup,
    )

    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://rebind.test' })

    // The route awaits hardenedFetch with no try/catch; Express surfaces the
    // failure as a 500. The important assertion is that no credentials were
    // ever stored — the connect-time block prevented any data write.
    expect(res.status).toBeGreaterThanOrEqual(500)
    const rawDb = (await import('./db/index.js')).default
    const row = rawDb.prepare('SELECT id, client_id FROM instances WHERE instance_url = ?').get('https://rebind.test')
    expect(row).toBeUndefined()
  })
})

// The sign-in route's own checks, before it talks to the host at all: other
// tests use an exempt test instance, which skips them.
describe('POST /auth/login — refuses unsafe instance URLs before contacting them', () => {
  afterEach(() => { vi.restoreAllMocks() })

  async function attempt(instance: string) {
    // Multi-tenant, as hosted: no single-instance lock to refuse these first.
    const env = await loadApp({ multiTenant: true })
    const rawDb = (await import('./db/index.js')).default
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance })
    const stored = rawDb.prepare('SELECT COUNT(*) AS n FROM instances').get() as { n: number }
    const pending = rawDb.prepare('SELECT COUNT(*) AS n FROM pending_oauth_states').get() as { n: number }
    return { res, stored: stored.n, pending: pending.n, fetched: fetchSpy.mock.calls.length }
  }

  it('refuses a plain HTTP instance', async () => {
    const r = await attempt('http://plain.social')
    expect(r.res.status).toBe(400)
    expect(r.res.body.error).toBe('Instance URL must use HTTPS')
    expect(r).toMatchObject({ stored: 0, pending: 0, fetched: 0 })
  })

  it.each(['https://10.0.0.5', 'https://169.254.169.254', 'https://localhost'])('refuses the private host %s', async (instance) => {
    const r = await attempt(instance)
    expect(r.res.status).toBe(400)
    expect(r.res.body.error).toBe('Invalid instance URL')
    expect(r).toMatchObject({ stored: 0, pending: 0, fetched: 0 })
  })

  it('refuses a public-looking name that resolves to a private address', async () => {
    const lookup = vi.spyOn(dnsPromises, 'lookup').mockResolvedValue([{ address: '192.168.1.10', family: 4 }] as unknown as dns.LookupAddress)
    const r = await attempt('https://sneaky.example')
    expect(lookup).toHaveBeenCalledWith('sneaky.example', expect.objectContaining({ all: true }))
    expect(r.res.status).toBe(400)
    expect(r.res.body.error).toBe('Invalid instance URL')
    expect(r).toMatchObject({ stored: 0, pending: 0, fetched: 0 })
  })

  it('lets the same name through this check when it resolves to a public address', async () => {
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as unknown as dns.LookupAddress)
    // The connect-time lookup then answers privately, so registering the app is blocked
    // at the socket and nothing leaves the test.
    vi.spyOn(dns, 'lookup').mockImplementation(
      ((_h: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
        if (opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }])
        else cb(null, '127.0.0.1', 4)
      }) as unknown as typeof dns.lookup,
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = await attempt('https://sneaky.example')
    expect(r.res.body.error).not.toBe('Invalid instance URL')
    expect(r.stored).toBe(0)
  })
})

// Sign-in must not be startable from another site: a cross-site GET could
// run the whole flow against an attacker-run Mastodon that approves
// instantly, signing the victim into the attacker's account (login CSRF).
describe('POST /auth/login — cross-site protection', () => {
  const mastodon = FULL_SCOPES
  afterEach(() => { delete process.env.INSTANCE_DOMAIN; vi.restoreAllMocks() })

  async function setup() {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const env = await loadApp()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret, registered_scope) VALUES (?, ?, ?, ?, ?)')
      .run(globalThis.crypto.randomUUID(), 'https://allowed.social', 'cid', 'csec', mastodon)
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '93.184.216.34', family: 4 }] as unknown as dns.LookupAddress,
    )
    const pendingCount = () => (rawDb.prepare('SELECT COUNT(*) AS n FROM pending_oauth_states').get() as { n: number }).n
    return { env, pendingCount }
  }

  it('refuses a POST without the CSRF header and starts no flow', async () => {
    const { env, pendingCount } = await setup()
    const res = await request(env.app).post('/auth/login').send({ instance: 'https://allowed.social' })
    expect(res.status).toBe(403)
    expect(pendingCount()).toBe(0)
  })

  it('no longer starts a flow from a plain GET link', async () => {
    const { env, pendingCount } = await setup()
    const res = await request(env.app).get('/auth/login?instance=https://allowed.social')
    expect(res.status).not.toBe(302)
    expect(pendingCount()).toBe(0)
  })

  it('binds the started flow to this browser with a state cookie', async () => {
    const { env } = await setup()
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://allowed.social' })
    const state = new URL(res.body.url).searchParams.get('state')
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] as unknown as string[])
    expect(cookies.some(c => c.startsWith(`oauth_state_${state}=1`))).toBe(true)
  })
})

describe('POST /auth/login — single-instance lock (INSTANCE_DOMAIN)', () => {
  afterEach(() => { delete process.env.INSTANCE_DOMAIN; vi.restoreAllMocks() })

  it('rejects a host other than INSTANCE_DOMAIN with instance_not_allowed', async () => {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const env = await loadApp()
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://other.social' })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'instance_not_allowed' })
  })

  it('lets the configured host through the lock to the SSRF guard', async () => {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const env = await loadApp()
    // Private IP => SSRF block ('Invalid instance URL'). Reaching that error
    // proves the lock allowed the host through instead of rejecting it first.
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '10.0.0.5', family: 4 }] as unknown as dns.LookupAddress,
    )
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://allowed.social' })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Invalid instance URL' })
  })

  it('normalizes a full URL in INSTANCE_DOMAIN to its hostname', async () => {
    process.env.INSTANCE_DOMAIN = 'https://allowed.social/'
    const env = await loadApp()
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '10.0.0.5', family: 4 }] as unknown as dns.LookupAddress,
    )
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'allowed.social' })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Invalid instance URL' })
  })

  it('accepts a domain that begins with "http" (no false scheme detection)', async () => {
    process.env.INSTANCE_DOMAIN = 'http2.example.com'
    const env = await loadApp()
    // Reaching the SSRF guard (not instance_not_configured / instance_not_allowed)
    // proves the domain parsed to a hostname and the lock allowed the matching host.
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '10.0.0.5', family: 4 }] as unknown as dns.LookupAddress,
    )
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'http2.example.com' })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Invalid instance URL' })
  })

  it('refuses all logins when INSTANCE_DOMAIN is unset (single-instance, unconfigured)', async () => {
    delete process.env.INSTANCE_DOMAIN
    const env = await loadApp()
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://anything.social' })
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ error: 'instance_not_configured' })
  })

  it('refuses to create a second instance when one for a different host already exists', async () => {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const env = await loadApp()
    // Simulate a DB that already holds a different instance (e.g. INSTANCE_DOMAIN was
    // changed across a restart). A fresh public IP would otherwise let registration
    // proceed; the guard must reject before that.
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)')
      .run('https://old.social', 'cid', 'csec')
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '93.184.216.34', family: 4 }] as unknown as dns.LookupAddress,
    )
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://allowed.social' })
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ error: 'instance_already_configured' })
    // No new instance row was created.
    const row = rawDb.prepare('SELECT id FROM instances WHERE instance_url = ?').get('https://allowed.social')
    expect(row).toBeUndefined()
  })

  it('allows the existing configured instance to keep signing in (no false positive)', async () => {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const env = await loadApp()
    const rawDb = (await import('./db/index.js')).default
    // The configured host is already registered with the full scope, so login skips
    // re-registration (no network) and returns the instance's OAuth authorize URL.
    // Reaching that URL proves the second-instance guard did not fire.
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret, registered_scope) VALUES (?, ?, ?, ?, ?)')
      .run(globalThis.crypto.randomUUID(), 'https://allowed.social', 'cid', 'csec', FULL_SCOPES)
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '93.184.216.34', family: 4 }] as unknown as dns.LookupAddress,
    )
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://allowed.social' })
    expect(res.status).toBe(200)
    expect(res.body.url).toContain('https://allowed.social/oauth/authorize')
  })

  it('multi-tenant mode ignores INSTANCE_DOMAIN and allows any host', async () => {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const env = await loadApp({ multiTenant: true })
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '10.0.0.5', family: 4 }] as unknown as dns.LookupAddress,
    )
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://other.social' })
    // Not instance_not_allowed: it passes the disabled lock and hits the SSRF guard.
    expect(res.body).toEqual({ error: 'Invalid instance URL' })
  })
})

describe('POST /auth/login and /auth/link — rejectInstance hook', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('refuses a rejected host before any DNS lookup or app registration', async () => {
    const rejectInstance = vi.fn((host: string) => host === 'blocked.social')
    const env = await loadApp({ multiTenant: true, rejectInstance })
    const lookup = vi.spyOn(dnsPromises, 'lookup')
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://Blocked.social/' })
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: 'instance_blocked' })
    expect(rejectInstance).toHaveBeenCalledWith('blocked.social')
    expect(lookup).not.toHaveBeenCalled()
    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM instances WHERE instance_url = ?').get('https://blocked.social')).toBeUndefined()
  })

  it('refuses linking a rejected host too', async () => {
    const env = await loadApp({ multiTenant: true, rejectInstance: (host) => host === 'blocked.social' })
    const { cookie } = await env.seedSession()
    const res = await request(env.app).post('/auth/link').set('x-requested-with', 'test').set('Cookie', cookie).send({ instance: 'blocked.social' })
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: 'instance_blocked' })
  })

  it('refuses a host whose earlier sign-in never finished, but not one already set up', async () => {
    const env = await loadApp({ multiTenant: true, rejectInstance: (host) => host.endsWith('blocked.social') })
    const abandoned = await env.seedSession({ instanceUrl: 'https://new.blocked.social' })
    const setUp = await env.seedSession({ instanceUrl: 'https://old.blocked.social' })
    env.db.markInstanceActivated(setUp.instanceId)
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '10.0.0.5', family: 4 }] as unknown as dns.LookupAddress,
    )
    const login = (instance: string, cookie = abandoned.cookie) =>
      request(env.app).post('/auth/login').set('x-requested-with', 'test').set('Cookie', cookie).send({ instance })
    expect((await login('https://new.blocked.social')).body).toEqual({ error: 'instance_blocked' })
    // Past the block, to the SSRF guard.
    expect((await login('https://old.blocked.social', setUp.cookie)).body).toEqual({ error: 'Invalid instance URL' })
  })

  it('lets other hosts through to the SSRF guard', async () => {
    const env = await loadApp({ multiTenant: true, rejectInstance: (host) => host === 'blocked.social' })
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '10.0.0.5', family: 4 }] as unknown as dns.LookupAddress,
    )
    const res = await request(env.app).post('/auth/login').set('x-requested-with', 'test').send({ instance: 'https://other.social' })
    expect(res.body).toEqual({ error: 'Invalid instance URL' })
  })
})

describe('GET /auth/signup-mode — instance lock fields', () => {
  afterEach(() => { delete process.env.INSTANCE_DOMAIN })

  it('reports the locked domain as required in single-instance mode', async () => {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const env = await loadApp()
    const res = await request(env.app).get('/auth/signup-mode')
    expect(res.status).toBe(200)
    expect(res.body.instance_domain).toBe('allowed.social')
    expect(res.body.instance_domain_required).toBe(true)
  })

  it('reports required + null domain when single-instance is unconfigured', async () => {
    delete process.env.INSTANCE_DOMAIN
    const env = await loadApp()
    const res = await request(env.app).get('/auth/signup-mode')
    expect(res.body.instance_domain).toBeNull()
    expect(res.body.instance_domain_required).toBe(true)
  })

  it('reports not-required + null domain in multi-tenant mode', async () => {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const env = await loadApp({ multiTenant: true })
    const res = await request(env.app).get('/auth/signup-mode')
    expect(res.body.instance_domain).toBeNull()
    expect(res.body.instance_domain_required).toBe(false)
  })
})

describe('reconcileSingleInstance — startup domain reconciliation', () => {
  // Fresh module graph (incl. a new :memory: DB) per test, then import the DB and
  // the reconcile fn from the SAME graph so they share the connection.
  async function loadReconcile() {
    vi.resetModules()
    const db = (await import('./db/index.js')).default
    const { reconcileSingleInstance } = await import('./create-app.js')
    return { db, reconcileSingleInstance }
  }

  let exitSpy: ReturnType<typeof vi.spyOn>
  let errSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => { delete process.env.INSTANCE_DOMAIN; exitSpy.mockRestore(); errSpy.mockRestore() })

  it('exits when the DB holds an instance for a host other than INSTANCE_DOMAIN', async () => {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const { db, reconcileSingleInstance } = await loadReconcile()
    db.prepare('INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)')
      .run('https://old.social', 'cid', 'csec')
    reconcileSingleInstance(false)
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('does not exit when the only instance matches INSTANCE_DOMAIN', async () => {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const { db, reconcileSingleInstance } = await loadReconcile()
    db.prepare('INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)')
      .run('https://allowed.social', 'cid', 'csec')
    reconcileSingleInstance(false)
    expect(exitSpy).not.toHaveBeenCalled()
  })

  it('does not exit in multi-tenant mode even with a mismatched instance', async () => {
    process.env.INSTANCE_DOMAIN = 'allowed.social'
    const { db, reconcileSingleInstance } = await loadReconcile()
    db.prepare('INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)')
      .run('https://old.social', 'cid', 'csec')
    reconcileSingleInstance(true)
    expect(exitSpy).not.toHaveBeenCalled()
  })

  it('does not exit when INSTANCE_DOMAIN is unset (single-instance, unconfigured)', async () => {
    delete process.env.INSTANCE_DOMAIN
    const { db, reconcileSingleInstance } = await loadReconcile()
    db.prepare('INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)')
      .run('https://old.social', 'cid', 'csec')
    reconcileSingleInstance(false)
    expect(exitSpy).not.toHaveBeenCalled()
  })
})
