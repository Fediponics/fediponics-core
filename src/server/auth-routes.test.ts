import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import dns from 'dns'
import dnsPromises from 'dns/promises'

process.env.DB_PATH = ':memory:'

async function loadApp() {
  vi.resetModules()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(), db, seedSession }
}

describe('POST /auth/logout', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('with ephemeral_token_mode=true: deletes the token AND its sessions', async () => {
    const { cookie, instanceId, tokenId, sessionId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })

    const res = await request(env.app)
      .post('/auth/logout')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(200)

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenId)).toBeUndefined()
    expect(rawDb.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId)).toBeUndefined()
    expect(env.db.getSessionById(sessionId)).toBeNull()
  })

  it('with ephemeral_token_mode=false: deletes only the session, preserves the token', async () => {
    const { cookie, tokenId, sessionId } = await env.seedSession()
    // ephemeral_token_mode default is false — don't touch it

    const res = await request(env.app)
      .post('/auth/logout')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(200)

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenId)).toBeDefined()
    expect(rawDb.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId)).toBeUndefined()
  })

  it('preserves OTHER tokens on the same instance when ephemeral logout fires', async () => {
    // Two admins of the same instance: A logs out (ephemeral), B keeps their token.
    const a = await env.seedSession({ instanceUrl: 'https://shared.social' })
    env.db.updateScannerConfig(a.instanceId, { ephemeral_token_mode: true })

    const rawDb = (await import('./db/index.js')).default
    const bToken = rawDb.prepare('INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)')
      .run(a.instanceId, 'admin-b-token', 'Bearer', 'admin:read admin:write').lastInsertRowid as number
    const bSession = env.db.createSession(bToken)

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')

    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(a.tokenId)).toBeUndefined()
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(bToken)).toBeDefined()
    expect(env.db.getSessionById(bSession)).not.toBeNull()
  })

  it('sweeps sessions for all linked instances on logout', async () => {
    // One app user with two linked instances. Logging out of either should
    // clear sessions for both — the cookie is gone, so the other sessions
    // would be unreachable anyway.
    const rawDb = (await import('./db/index.js')).default
    const a = await env.seedSession({ instanceUrl: 'https://instanceA.social' })

    const instB = rawDb.prepare('INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)')
      .run('https://instanceB.social', 'cidB', 'csecB')
    const tokenB = rawDb.prepare('INSERT INTO tokens (instance_id, access_token, token_type, scope, app_user_id) VALUES (?, ?, ?, ?, ?)')
      .run(instB.lastInsertRowid, 'tok-b', 'Bearer', 'admin:read', a.appUserId).lastInsertRowid as number
    const sessionB = env.db.createSession(tokenB)

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')

    expect(env.db.getSessionById(a.sessionId)).toBeNull()
    expect(env.db.getSessionById(sessionB)).toBeNull()
    // Tokens themselves are preserved (non-ephemeral)
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(a.tokenId)).toBeDefined()
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenB)).toBeDefined()
  })

  it('does not sweep sessions belonging to a different app user', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://userA.social' })
    const b = await env.seedSession({ instanceUrl: 'https://userB.social' })

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')

    // A's session is gone, B's is untouched
    expect(env.db.getSessionById(a.sessionId)).toBeNull()
    expect(env.db.getSessionById(b.sessionId)).not.toBeNull()
  })

  it('sweeps all dangling sessions for the same token on logout', async () => {
    // Multiple sessions can accumulate for the same token (e.g. from instance
    // switches that create new sessions without deleting old ones). All should
    // be cleaned up on logout regardless of which session cookie is sent.
    const rawDb = (await import('./db/index.js')).default
    const { createSession } = await import('./db/index.js')
    const a = await env.seedSession()
    const extraSession1 = createSession(a.tokenId)
    const extraSession2 = createSession(a.tokenId)

    await request(env.app)
      .post('/auth/logout')
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')

    expect(rawDb.prepare('SELECT COUNT(*) as cnt FROM sessions WHERE token_id = ?').get(a.tokenId)).toEqual({ cnt: 0 })
    expect(env.db.getSessionById(extraSession1)).toBeNull()
    expect(env.db.getSessionById(extraSession2)).toBeNull()
  })

  it('returns 200 even when called without a session cookie (no-op)', async () => {
    const res = await request(env.app)
      .post('/auth/logout')
      .set('x-requested-with', 'test')
    expect(res.status).toBe(200)
  })
})

describe('GET /auth/login — SSRF guards on user-supplied instance hostname', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })
  afterEach(() => vi.restoreAllMocks())

  it('returns 400 when the supplied hostname resolves to a private IP (pre-flight blocked)', async () => {
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '10.0.0.5', family: 4 }] as unknown as dns.LookupAddress,
    )

    const res = await request(env.app).get('/auth/login?instance=https://internal.test')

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

    const res = await request(env.app).get('/auth/login?instance=https://rebind.test')

    // The route awaits hardenedFetch with no try/catch; Express surfaces the
    // failure as a 500. The important assertion is that no credentials were
    // ever stored — the connect-time block prevented any data write.
    expect(res.status).toBeGreaterThanOrEqual(500)
    const rawDb = (await import('./db/index.js')).default
    const row = rawDb.prepare('SELECT id, client_id FROM instances WHERE instance_url = ?').get('https://rebind.test')
    expect(row).toBeUndefined()
  })
})
