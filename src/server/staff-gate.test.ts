import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// The callback and the re-check both reach Mastodon through instanceFetch.
const instanceFetchSpy = vi.fn(async (_url: string) => new Response('{}', { status: 200 }))
const captureMessageSpy = vi.fn()
vi.mock('@sentry/node', async () => {
  const actual = await vi.importActual<typeof import('@sentry/node')>('@sentry/node')
  return { ...actual, captureMessage: captureMessageSpy }
})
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
  const rawDb = db.default
  const reverify = await import('./staff-reverify.js')
  return { app: buildTestApp(), db, rawDb, seedSession, reverify }
}

function verifyCredentials(permissions: string, roleName = 'Role') {
  return new Response(JSON.stringify({ username: 'someone', display_name: 'someone', role: { name: roleName, permissions } }), { status: 200 })
}

describe('GET /auth/callback — staff gate', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  async function signInWith(permissions: string) {
    const { instanceId } = await env.seedSession()
    instanceFetchSpy.mockImplementation(async (url: string) => {
      if (url.endsWith('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: 'new-token', token_type: 'Bearer', scope: 'read admin:read' }), { status: 200 })
      }
      if (url.endsWith('/verify_credentials')) return verifyCredentials(permissions)
      return new Response('{}', { status: 200 })
    })
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null)
    return request(env.app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)
  }

  it('turns away a regular user even though their bitmask is non-zero', async () => {
    const res = await signInWith('65536')
    expect(res.headers.location).toMatch(/error=not_staff/)
    expect([res.headers['set-cookie'] ?? []].flat().join(';')).not.toMatch(/session=[^;]/)
  })

  it('tells the host when someone who was staff here signs in without the role', async () => {
    vi.resetModules()
    const { initEncryption } = await import('./encryption.js')
    initEncryption()
    const { buildTestApp, seedSession } = await import('./test-helpers.js')
    const db = await import('./db/index.js')
    const onStaffRoleLost = vi.fn()
    const app = buildTestApp({ onStaffRoleLost })
    const { instanceId, tokenId, appUserId } = await seedSession()
    db.default.prepare("UPDATE tokens SET username = 'someone' WHERE id = ?").run(tokenId)
    // An older row for the same person, its username in a different case.
    const older = await seedSession({ instanceUrl: 'https://seed.social' })
    db.default.prepare("UPDATE tokens SET username = 'Someone', instance_id = ? WHERE id = ?").run(instanceId, older.tokenId)
    instanceFetchSpy.mockImplementation(async (url: string) => {
      if (url.endsWith('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: 'new-token', token_type: 'Bearer', scope: 'read admin:read' }), { status: 200 })
      }
      if (url.endsWith('/verify_credentials')) return verifyCredentials('65536')
      return new Response('{}', { status: 200 })
    })
    const state = db.createPendingOauthState(instanceId, 'read admin:read', null)
    const res = await request(app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.headers.location).toMatch(/error=not_staff/)
    expect(onStaffRoleLost).toHaveBeenCalledWith({ tokenId, appUserId, instanceId })
    expect(onStaffRoleLost).toHaveBeenCalledWith({ tokenId: older.tokenId, appUserId: older.appUserId, instanceId })
  })

  it('still sends someone to the not_staff page when the host fails to act on it', async () => {
    vi.resetModules()
    const { initEncryption } = await import('./encryption.js')
    initEncryption()
    const { buildTestApp, seedSession } = await import('./test-helpers.js')
    const db = await import('./db/index.js')
    const app = buildTestApp({ onStaffRoleLost: async () => { throw new Error('database is locked') } })
    const { instanceId, tokenId } = await seedSession()
    db.default.prepare("UPDATE tokens SET username = 'someone' WHERE id = ?").run(tokenId)
    instanceFetchSpy.mockImplementation(async (url: string) => {
      if (url.endsWith('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: 'new-token', token_type: 'Bearer', scope: 'read admin:read' }), { status: 200 })
      }
      if (url.endsWith('/verify_credentials')) return verifyCredentials('65536')
      return new Response('{}', { status: 200 })
    })
    const state = db.createPendingOauthState(instanceId, 'read admin:read', null)
    const res = await request(app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)
    expect(res.status).toBe(302)
    expect(res.headers.location).toMatch(/error=not_staff/)
  })

  it('signs in the default Moderator role, recorded as not an administrator', async () => {
    const res = await signInWith('1308')
    expect(res.headers.location).not.toMatch(/error=/)
    const row = env.rawDb.prepare("SELECT is_instance_admin, staff_verified_at FROM tokens WHERE username = 'someone'").get() as { is_instance_admin: number; staff_verified_at: number | null }
    expect(row.is_instance_admin).toBe(0)
    expect(row.staff_verified_at).not.toBeNull()
  })

  it('clears any re-check backoff, since signing in just reached the instance', async () => {
    const { instanceId, tokenId } = await env.seedSession()
    const future = Math.floor(Date.now() / 1000) + 3600
    env.rawDb.prepare("UPDATE tokens SET username = 'someone', staff_check_failures = 3, staff_check_next_at = ? WHERE id = ?").run(future, tokenId)
    instanceFetchSpy.mockImplementation(async (url: string) => url.endsWith('/oauth/token')
      ? new Response(JSON.stringify({ access_token: 'new-token', token_type: 'Bearer', scope: 'read admin:read' }), { status: 200 })
      : verifyCredentials('1308'))
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null)
    await request(env.app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    const row = env.rawDb.prepare('SELECT staff_check_failures, staff_check_next_at FROM tokens WHERE id = ?').get(tokenId)
    expect(row).toEqual({ staff_check_failures: 0, staff_check_next_at: null })
  })

  it('signs in an administrator', async () => {
    const res = await signInWith('1')
    expect(res.headers.location).not.toMatch(/error=/)
  })

  // A server with a Mastodon-compatible client API: no role bitmask, and
  // optionally no admin:read in the granted scope.
  async function signInToOther(software: string, scope: string, role?: { name: string; permissions: string }) {
    const { instanceId } = await env.seedSession()
    instanceFetchSpy.mockImplementation(async (url: string) => {
      if (url.endsWith('/oauth/token')) return new Response(JSON.stringify({ access_token: 't', token_type: 'Bearer', scope }), { status: 200 })
      if (url.endsWith('/verify_credentials')) return new Response(JSON.stringify({ username: 'someone', role }), { status: 200 })
      if (url.endsWith('/.well-known/nodeinfo')) {
        return new Response(JSON.stringify({ links: [{ rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0', href: '/nodeinfo/2.0' }] }))
      }
      if (url.endsWith('/nodeinfo/2.0')) return new Response(JSON.stringify({ software: { name: software } }))
      return new Response('{}', { status: 200 })
    })
    const state = env.db.createPendingOauthState(instanceId, 'read admin:read', null)
    return request(env.app).get(`/auth/callback?code=c&state=${state}`).set('Cookie', `oauth_state_${state}=1`)
  }

  it.each([
    ['without admin:read', 'read'],
    ['with admin:read but no role', 'read admin:read'],
  ])('reports a non-Mastodon server as unsupported (%s)', async (_label, scope) => {
    const res = await signInToOther('pleroma', scope)
    expect(res.headers.location).toMatch(/\/signin\?error=unsupported_platform&software=pleroma$/)
    expect([res.headers['set-cookie'] ?? []].flat().join(';')).not.toMatch(/session=[^;]/)
  })

  it('keeps not_staff for a non-staff user on a Mastodon fork that has roles', async () => {
    const res = await signInToOther('kmyblue', 'read admin:read', { name: '', permissions: '65536' })
    expect(res.headers.location).toMatch(/error=not_staff$/)
  })

  it('reports known non-Mastodon software as unsupported even when it returns a role', async () => {
    const res = await signInToOther('gotosocial', 'read admin:read', { name: 'user', permissions: '0' })
    expect(res.headers.location).toMatch(/\/signin\?error=unsupported_platform&software=gotosocial$/)
  })

  it.each([
    ['read', 'insufficient_permissions'],
    ['read admin:read', 'not_staff'],
  ])('keeps the Mastodon error for a Mastodon server (scope %s)', async (scope, error) => {
    const res = await signInToOther('mastodon', scope)
    expect(res.headers.location).toMatch(new RegExp(`error=${error}$`))
  })
})

describe('runStaffReverifyTick', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset(); captureMessageSpy.mockReset() })

  const backoff = (tokenId: string) =>
    env.rawDb.prepare('SELECT staff_check_failures AS failures, staff_check_next_at AS nextAt FROM tokens WHERE id = ?').get(tokenId) as { failures: number; nextAt: number | null }

  const liveSessions = (tokenId: string) =>
    (env.rawDb.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_id = ?').get(tokenId) as { n: number }).n

  const verifiedAt = (tokenId: string) =>
    (env.rawDb.prepare('SELECT staff_verified_at FROM tokens WHERE id = ?').get(tokenId) as { staff_verified_at: number | null }).staff_verified_at

  it('keeps a still-staff session and stamps the token as verified, refreshing its role fields', async () => {
    const { tokenId } = await env.seedSession()
    instanceFetchSpy.mockImplementation(async () => verifyCredentials('1', 'Owner'))

    await env.reverify.runStaffReverifyTick()

    expect(liveSessions(tokenId)).toBe(1)
    expect(verifiedAt(tokenId)).not.toBeNull()
    const row = env.rawDb.prepare('SELECT role, is_instance_admin FROM tokens WHERE id = ?').get(tokenId) as { role: string; is_instance_admin: number }
    expect(row).toEqual({ role: 'Owner', is_instance_admin: 1 })
  })

  it('signs out someone Mastodon no longer reports as staff, but keeps the token', async () => {
    const { tokenId, sessionId } = await env.seedSession()
    instanceFetchSpy.mockImplementation(async () => verifyCredentials('65536'))

    await env.reverify.runStaffReverifyTick()

    expect(liveSessions(tokenId)).toBe(0)
    expect(await env.db.getSessionById(sessionId)).toBeNull()
    expect(env.rawDb.prepare('SELECT 1 FROM tokens WHERE id = ?').get(tokenId)).toBeDefined()
  })

  it.each([401, 403, 422])('signs out when Mastodon answers %i (revoked token / disabled login)', async (status) => {
    const { tokenId } = await env.seedSession()
    instanceFetchSpy.mockImplementation(async () => new Response('{"error":"x"}', { status }))

    await env.reverify.runStaffReverifyTick()

    expect(liveSessions(tokenId)).toBe(0)
  })

  it('tells the host about a lost staff role, but not a refusal, which may be a firewall or a revoked token', async () => {
    const onStaffRoleLost = vi.fn()
    const demoted = await env.seedSession({ instanceUrl: 'https://demoted.social' })
    const disabled = await env.seedSession({ instanceUrl: 'https://disabled.social' })
    const revoked = await env.seedSession({ instanceUrl: 'https://revoked.social' })
    instanceFetchSpy.mockImplementation(async (url: string) =>
      url.startsWith('https://demoted.social') ? verifyCredentials('65536')
        : new Response('{"error":"x"}', { status: url.startsWith('https://disabled.social') ? 403 : 401 }))

    await env.reverify.runStaffReverifyTick(onStaffRoleLost)

    expect(onStaffRoleLost.mock.calls).toEqual([[{ tokenId: demoted.tokenId, appUserId: demoted.appUserId, instanceId: demoted.instanceId }]])
    // Both refused tokens are still signed out.
    for (const t of [disabled, revoked]) expect(liveSessions(t.tokenId)).toBe(0)
  })

  it.each([429, 500, 503])('leaves the session alone on a transient %i and retries next tick', async (status) => {
    const { tokenId } = await env.seedSession()
    instanceFetchSpy.mockImplementation(async () => new Response('', { status }))

    await env.reverify.runStaffReverifyTick()

    expect(liveSessions(tokenId)).toBe(1)
    expect(verifiedAt(tokenId)).toBeNull()
    expect(backoff(tokenId).failures).toBe(1)
  })

  it('leaves the session alone when the instance is unreachable', async () => {
    const { tokenId } = await env.seedSession()
    instanceFetchSpy.mockImplementation(async () => { throw new TypeError('fetch failed') })

    await env.reverify.runStaffReverifyTick()

    expect(liveSessions(tokenId)).toBe(1)
  })

  it('skips a token whose credential is erased or unreadable, and checks the rest', async () => {
    const unreadable = await env.seedSession({ instanceUrl: 'https://unreadable.social' })
    const erased = await env.seedSession({ instanceUrl: 'https://erased.social' })
    const healthy = await env.seedSession({ instanceUrl: 'https://healthy.social' })
    env.rawDb.prepare('UPDATE tokens SET access_token = ? WHERE id = ?').run('enc:v1:bad:bad:bad', unreadable.tokenId)
    env.rawDb.prepare("UPDATE tokens SET access_token = '' WHERE id = ?").run(erased.tokenId)
    instanceFetchSpy.mockImplementation(async () => verifyCredentials('1', 'Owner'))

    await env.reverify.runStaffReverifyTick()

    expect(instanceFetchSpy.mock.calls.map(([url]) => new URL(String(url)).host)).toEqual(['healthy.social'])
    expect(verifiedAt(healthy.tokenId)).not.toBeNull()
  })

  it('skips a token verified within the interval', async () => {
    const { tokenId } = await env.seedSession()
    env.rawDb.prepare('UPDATE tokens SET staff_verified_at = ? WHERE id = ?').run(Math.floor(Date.now() / 1000), tokenId)

    await env.reverify.runStaffReverifyTick()

    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })

  it('skips a token with no live session', async () => {
    const { tokenId } = await env.seedSession()
    env.rawDb.prepare('DELETE FROM sessions WHERE token_id = ?').run(tokenId)

    await env.reverify.runStaffReverifyTick()

    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })

  it('re-checks a token verified longer ago than the interval', async () => {
    const { tokenId } = await env.seedSession()
    const twoDaysAgo = Math.floor(Date.now() / 1000) - 2 * 24 * 60 * 60
    env.rawDb.prepare('UPDATE tokens SET staff_verified_at = ? WHERE id = ?').run(twoDaysAgo, tokenId)
    instanceFetchSpy.mockImplementation(async () => verifyCredentials('1308'))

    await env.reverify.runStaffReverifyTick()

    expect(instanceFetchSpy).toHaveBeenCalledTimes(1)
    expect(verifiedAt(tokenId)).toBeGreaterThan(twoDaysAgo)
  })

  it('backs off after an unreachable instance instead of retrying it every tick', async () => {
    const { tokenId } = await env.seedSession()
    instanceFetchSpy.mockImplementation(async () => { throw new TypeError('fetch failed') })

    await env.reverify.runStaffReverifyTick()
    const now = Math.floor(Date.now() / 1000)
    expect(backoff(tokenId).failures).toBe(1)
    expect(backoff(tokenId).nextAt).toBeGreaterThanOrEqual(now + 3600 - 5)

    instanceFetchSpy.mockClear()
    await env.reverify.runStaffReverifyTick()
    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })

  it('does not let a full batch of backed-off tokens starve a healthy one', async () => {
    const future = Math.floor(Date.now() / 1000) + 3600
    for (let i = 0; i < 50; i++) {
      const { tokenId } = await env.seedSession({ instanceUrl: `https://dead${i}.example` })
      env.rawDb.prepare('UPDATE tokens SET staff_check_failures = 1, staff_check_next_at = ? WHERE id = ?').run(future, tokenId)
    }
    // Verified once, long ago — later in the queue than every never-verified dead token.
    const { tokenId: healthy } = await env.seedSession({ instanceUrl: 'https://alive.example' })
    env.rawDb.prepare('UPDATE tokens SET staff_verified_at = 1 WHERE id = ?').run(healthy)
    instanceFetchSpy.mockImplementation(async () => verifyCredentials('1308'))

    await env.reverify.runStaffReverifyTick()

    expect(instanceFetchSpy).toHaveBeenCalledTimes(1)
    expect(verifiedAt(healthy)).toBeGreaterThan(1)
  })

  it('retries once the backoff has passed, and a success clears it', async () => {
    const { tokenId } = await env.seedSession()
    env.rawDb.prepare('UPDATE tokens SET staff_check_failures = 3, staff_check_next_at = ? WHERE id = ?').run(Math.floor(Date.now() / 1000) - 1, tokenId)
    instanceFetchSpy.mockImplementation(async () => verifyCredentials('1308'))

    await env.reverify.runStaffReverifyTick()

    expect(backoff(tokenId)).toEqual({ failures: 0, nextAt: null })
    expect(verifiedAt(tokenId)).not.toBeNull()
  })

  it('warns once a token has gone unconfirmed for over a day, alerting Sentry only once per streak', async () => {
    const { tokenId } = await env.seedSession()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    instanceFetchSpy.mockImplementation(async () => new Response('', { status: 502 }))
    const failOnce = async () => {
      env.rawDb.prepare('UPDATE tokens SET staff_check_next_at = NULL WHERE id = ?').run(tokenId)
      await env.reverify.runStaffReverifyTick()
    }

    for (let i = 0; i < 4; i++) await failOnce()
    expect(warn).not.toHaveBeenCalled()
    expect(captureMessageSpy).not.toHaveBeenCalled()

    await failOnce()
    await failOnce()
    expect(warn).toHaveBeenCalledTimes(2)
    expect(captureMessageSpy).toHaveBeenCalledTimes(1)
    expect(String(captureMessageSpy.mock.calls[0][0])).toMatch(/5 consecutive failed checks/)
    warn.mockRestore()
  })

  // Simulates the user re-signing in while the check is in flight: new token ciphertext, new session.
  async function signInAgainDuringCheck(tokenId: string, respond: () => Response) {
    const { encrypt } = await import('./encryption.js')
    const { tokenContext } = await import('./db/encryption-contexts.js')
    let newSessionId = ''
    instanceFetchSpy.mockImplementation(async () => {
      env.rawDb.prepare('UPDATE tokens SET access_token = ?, staff_verified_at = NULL WHERE id = ?').run(encrypt('fresh-token', tokenContext(tokenId)), tokenId)
      newSessionId = await env.db.createSession(tokenId)
      return respond()
    })
    await env.reverify.runStaffReverifyTick()
    return newSessionId
  }

  it.each([
    ['a revoked old token (401)', () => new Response('{}', { status: 401 })],
    ['a non-staff answer', () => verifyCredentials('65536')],
  ])('does not end a session created by a fresh sign-in after the check began, on %s', async (_label, respond) => {
    const { tokenId } = await env.seedSession()
    const newSessionId = await signInAgainDuringCheck(tokenId, respond)
    expect(await env.db.getSessionById(newSessionId)).not.toBeNull()
  })

  it('does not overwrite the fresh sign-in with the stale check result', async () => {
    const { tokenId } = await env.seedSession()
    await signInAgainDuringCheck(tokenId, () => verifyCredentials('1', 'Stale'))
    const row = env.rawDb.prepare('SELECT role, staff_verified_at FROM tokens WHERE id = ?').get(tokenId) as { role: string | null; staff_verified_at: number | null }
    expect(row).toEqual({ role: null, staff_verified_at: null })
  })

  it('does not back off a token that was replaced while the check failed', async () => {
    const { tokenId } = await env.seedSession()
    await signInAgainDuringCheck(tokenId, () => new Response('', { status: 503 }))
    expect(backoff(tokenId)).toEqual({ failures: 0, nextAt: null })
  })
})

describe('staffCheckBackoffSeconds', () => {
  it('doubles from an hour and caps at a day', async () => {
    const { staffCheckBackoffSeconds } = await import('./staff-reverify.js')
    expect([1, 2, 3, 4, 5, 6, 20].map(staffCheckBackoffSeconds)).toEqual([3600, 7200, 14400, 28800, 57600, 86400, 86400])
  })
})
