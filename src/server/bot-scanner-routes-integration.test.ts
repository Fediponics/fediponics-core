import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'
// instanceFetch uses undici's hardenedFetch, bypassing vi.stubGlobal
// ('fetch'). ALLOW_TEST_INSTANCE makes it fall back to globalThis.fetch
// for the test URL so our stub intercepts.
process.env.ALLOW_TEST_INSTANCE = 'https://example.social'

// Stub DNS resolution to a public-looking IP so the SSRF guard in /bot-scanner/run
// lets the synthetic `.social` test hostnames through. Without this, dns.lookup
// would either fail (NXDOMAIN → 400) or resolve to whatever the test host's
// resolver returns — neither is hermetic.
vi.mock('dns/promises', () => ({
  default: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}))

// Builds a mock fetch that returns scripted responses based on the URL the
// route handler hits during verify_credentials / admin probe / Mastodon API.
function scriptedFetch(routes: Array<{ match: string; status: number; body?: unknown }>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    const hit = routes.find(r => url.includes(r.match))
    if (!hit) throw new Error(`unexpected fetch in test: ${url}`)
    return {
      status: hit.status,
      ok: hit.status >= 200 && hit.status < 300,
      headers: { get: () => null },
      json: () => Promise.resolve(hit.body ?? {}),
      text: () => Promise.resolve(''),
    } as unknown as Response
  })
}

async function loadApp() {
  vi.resetModules()
  const { buildTestApp } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  const botScanner = await import('./bot-scanner-routes.js')
  return { app: buildTestApp(), db, botScanner }
}

// Insert the test instance so getInstanceIdByHostname succeeds for it.
async function seedInstance(instanceUrl = 'https://example.social') {
  const rawDb = (await import('./db/index.js')).default
  const instanceId = globalThis.crypto.randomUUID()
  rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(instanceId, instanceUrl, 'cid', 'csec')
  return { instanceId, instanceUrl }
}

describe('POST /bot-scanner/run — header validation', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => {
    env = await loadApp()
    env.botScanner.__testing.reset()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('returns 400 when the Authorization header is missing', async () => {
    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('X-Mastodon-Instance', 'https://example.social')
      .send({})
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/Authorization/i)
  })

  it('returns 400 when the Authorization header is malformed (no Bearer prefix)', async () => {
    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'token-without-bearer')
      .set('X-Mastodon-Instance', 'https://example.social')
      .send({})
    expect(res.status).toBe(400)
  })

  it('returns 400 when the X-Mastodon-Instance header is missing', async () => {
    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer test-token')
      .send({})
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/Mastodon-Instance/i)
  })

  it('returns 400 when X-Mastodon-Instance is not https', async () => {
    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer test-token')
      .set('X-Mastodon-Instance', 'http://example.social')
      .send({})
    expect(res.status).toBe(400)
  })

  it('returns 400 when X-Mastodon-Instance is a private/loopback host (SSRF guard)', async () => {
    // No fetch stub — the guard should reject before any Mastodon dial.
    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer test-token')
      .set('X-Mastodon-Instance', 'https://localhost:3000')
      .send({})
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/X-Mastodon-Instance/i)
  })
})

describe('POST /bot-scanner/run — auth + lookup flow', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => {
    env = await loadApp()
    env.botScanner.__testing.reset()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('returns 401 when verify_credentials rejects the token', async () => {
    await seedInstance()
    vi.stubGlobal('fetch', scriptedFetch([
      { match: 'verify_credentials', status: 401 },
    ]))

    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer bad-token')
      .set('X-Mastodon-Instance', 'https://example.social')
      .send({})

    expect(res.status).toBe(401)
  })

  it('returns 403 when the token holder has no admin role', async () => {
    await seedInstance()
    vi.stubGlobal('fetch', scriptedFetch([
      { match: 'verify_credentials', status: 200, body: { username: 'u', role: { permissions: '0' } } },
    ]))

    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer non-admin')
      .set('X-Mastodon-Instance', 'https://example.social')
      .send({})

    expect(res.status).toBe(403)
  })

  it('returns 403 when the admin probe fails (token lacks admin:read)', async () => {
    await seedInstance()
    vi.stubGlobal('fetch', scriptedFetch([
      { match: 'verify_credentials', status: 200, body: { username: 'u', role: { permissions: '1' } } },
      { match: '/api/v1/admin/accounts', status: 403 },
    ]))

    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer scoped-token')
      .set('X-Mastodon-Instance', 'https://example.social')
      .send({})

    expect(res.status).toBe(403)
  })

  it('returns 404 when the instance is not registered in this app', async () => {
    // Note: NO seedInstance() — the app has no record of this instance
    // even though Mastodon itself (mocked below) accepts the token. Uses
    // the ALLOW_TEST_INSTANCE hostname (see top of file) so verifyToken's
    // instanceFetch call is intercepted by the fetch stub instead of
    // attempting a real network connection.
    vi.stubGlobal('fetch', scriptedFetch([
      { match: 'verify_credentials', status: 200, body: { username: 'u', role: { permissions: '1' } } },
      { match: '/api/v1/admin/accounts', status: 200, body: [] },
    ]))

    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer good-token')
      .set('X-Mastodon-Instance', 'https://example.social')
      .send({})

    expect(res.status).toBe(404)
  })
})

describe('POST /bot-scanner/run — rate limit', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => {
    env = await loadApp()
    env.botScanner.__testing.reset()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('returns 429 with Retry-After when a previous call is within the 60s window', async () => {
    const { instanceId } = await seedInstance()
    // Pre-populate the rate limit map for this instance
    env.botScanner.__testing.note(instanceId)

    vi.stubGlobal('fetch', scriptedFetch([
      { match: 'verify_credentials', status: 200, body: { username: 'u', role: { permissions: '1' } } },
      { match: '/api/v1/admin/accounts', status: 200, body: [] },
    ]))

    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer good-token')
      .set('X-Mastodon-Instance', 'https://example.social')
      .send({})

    expect(res.status).toBe(429)
    expect(res.headers['retry-after']).toBeDefined()
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
    expect(res.body.retry_after_seconds).toBeGreaterThan(0)
  })
})

describe('POST /bot-scanner/run — entitlement gate', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => {
    env = await loadApp()
    env.botScanner.__testing.reset()
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    ;(await import('./entitlements-hooks.js')).setEntitlementsHook(null)
  })

  // The route authenticates with a Mastodon token, not a session, so the
  // /api gate a deployment may apply never sees it.
  it('returns 402 and does not scan when the deployment reports the external scan API disabled', async () => {
    const { instanceId } = await seedInstance()
    const { setEntitlementsHook } = await import('./entitlements-hooks.js')
    setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true,
      customListsEnabled: true, onboardingEnabled: true, externalScanApiEnabled: false, scheduledScanningEnabled: true, notificationsEnabled: true,
      timelineScanEnabled: true,
    }))
    vi.stubGlobal('fetch', scriptedFetch([
      { match: 'verify_credentials', status: 200, body: { username: 'u', role: { permissions: '1' } } },
      { match: '/api/v1/admin/accounts', status: 200, body: [] },
    ]))

    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer good-token')
      .set('X-Mastodon-Instance', 'https://example.social')
      .send({})

    expect(res.status).toBe(402)
    // Not counted against the per-minute limit, since no scan ran.
    expect(env.botScanner.__testing.check(instanceId)).toBeNull()
  })
})

describe('POST /bot-scanner/run — orphan warning surfacing', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => {
    env = await loadApp()
    env.botScanner.__testing.reset()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('includes the orphan-token warning when ephemeral mode is on and stale tokens exist', async () => {
    const { instanceId } = await seedInstance()
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    // Insert a sibling token with no session = orphan
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)')
      .run(instanceId, 'orphan', 'Bearer', 'admin:read')

    // Mock Mastodon for: verify, admin probe, then runScan internals
    // (instance info + admin/accounts list). Empty accounts → fast scan, no actions.
    vi.stubGlobal('fetch', scriptedFetch([
      { match: 'verify_credentials', status: 200, body: { username: 'u', role: { permissions: '1' } } },
      { match: '/api/v1/admin/accounts?limit=1', status: 200, body: [] },
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts?local=true', status: 200, body: [] },
    ]))

    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer good-token')
      .set('X-Mastodon-Instance', 'https://example.social')
      .send({ dry_run: true })

    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.warnings).toBeDefined()
    expect(res.body.warnings.some((w: string) => w.toLowerCase().includes('stored token'))).toBe(true)
  })

  it('returns warnings: [] when ephemeral mode is off (no orphan check runs)', async () => {
    await seedInstance()

    vi.stubGlobal('fetch', scriptedFetch([
      { match: 'verify_credentials', status: 200, body: { username: 'u', role: { permissions: '1' } } },
      { match: '/api/v1/admin/accounts?limit=1', status: 200, body: [] },
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts?local=true', status: 200, body: [] },
    ]))

    const res = await request(env.app)
      .post('/bot-scanner/run')
      .set('Authorization', 'Bearer good-token')
      .set('X-Mastodon-Instance', 'https://example.social')
      .send({ dry_run: true })

    expect(res.status).toBe(200)
    expect(res.body.warnings).toEqual([])
  })
})
