import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'

process.env.DB_PATH = ':memory:'

// Hoist the mock so it's available before any import runs.
const mockInstanceFetch = vi.hoisted(() => vi.fn())
vi.mock('../ssrf.js', () => ({ instanceFetch: mockInstanceFetch }))

let app: Express
let cookie: string
let tokenId: string
let instanceId: string
let rateLimitStore: Map<string, { limit: number; remaining: number; reset: string }>
let rawDb: typeof import('../db/index.js')['default']

beforeAll(async () => {
  const { buildTestApp, seedSession } = await import('../test-helpers.js')
  const { rateLimitStore: rs } = await import('./mastodon-proxy.js')
  const db = await import('../db/index.js')
  app = buildTestApp()
  rateLimitStore = rs
  rawDb = db.default
  const session = await seedSession()
  cookie = session.cookie
  tokenId = session.tokenId
  instanceId = session.instanceId
})

beforeEach(() => {
  vi.clearAllMocks()
  rateLimitStore.clear()
})

function mockSuccessResponse(body: unknown = [], rateLimitHeaders = true) {
  mockInstanceFetch.mockResolvedValue({
    status: 200,
    ok: true,
    json: async () => body,
    headers: {
      get: (name: string) => {
        if (!rateLimitHeaders) return null
        return ({ 'x-ratelimit-limit': '300', 'x-ratelimit-remaining': '299', 'x-ratelimit-reset': '2099-12-31T00:00:00Z', link: null } as Record<string, string | null>)[name] ?? null
      },
    },
  })
}

describe('ForbiddenMastodonActionError → 403', () => {
  it('blocks a disallowed account action type', async () => {
    // "delete" is not in ALLOWED_ACCOUNT_ACTION_TYPES — the guard fires before fetch
    const res = await request(app)
      .post('/api/admin/accounts/123/action')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ type: 'delete' })

    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/Blocked account action type/)
  })
})

describe('ElevationRequiredError → 403 elevation_required', () => {
  it('returns elevation_required when token lacks admin:write scope for an admin POST', async () => {
    // Re-seed a session with read-only scope so the scope check fires
    const { seedSession } = await import('../test-helpers.js')
    const limited = await seedSession({ instanceUrl: 'https://limited.social', scope: 'admin:read' })

    const res = await request(app)
      .post('/api/admin/accounts/123/action')
      .set('Cookie', limited.cookie)
      .set('x-requested-with', 'test')
      .send({ type: 'silence' })

    expect(res.status).toBe(403)
    expect(res.body.error).toBe('elevation_required')
    expect(res.body.needed).toBe('admin:write')
  })
})

describe('Mastodon 429 → proxy 429', () => {
  it('forwards a 429 from the upstream Mastodon instance', async () => {
    mockInstanceFetch.mockResolvedValue({
      status: 429,
      ok: false,
      headers: { get: (name: string) => name === 'x-ratelimit-reset' ? '2099-12-31T00:00:00Z' : null },
    })

    const res = await request(app)
      .get('/api/admin/accounts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(429)
    expect(res.body.error).toMatch(/Rate limited/)
    expect(res.body.reset).toBe('2099-12-31T00:00:00Z')
  })
})

describe('rate limit header forwarding', () => {
  it('stores rate limit info in rateLimitStore after a successful response', async () => {
    mockSuccessResponse([])

    await request(app)
      .get('/api/admin/accounts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    const stored = rateLimitStore.get(tokenId)
    expect(stored).toBeDefined()
    expect(stored!.limit).toBe(300)
    expect(stored!.remaining).toBe(299)
  })

  it('does not store rate limit info when headers are absent', async () => {
    mockSuccessResponse([], false)

    await request(app)
      .get('/api/admin/accounts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(rateLimitStore.has(tokenId)).toBe(false)
  })
})

describe('rateLimitStore FIFO eviction at capacity', () => {
  it('evicts the oldest entry when the store reaches 1000 entries', async () => {
    mockSuccessResponse([])

    // Pre-fill with 1000 entries for token IDs 2..1001
    // (the session token ID is 1 — not in this range)
    const dummyInfo = { limit: 100, remaining: 50, reset: '2099-12-31T00:00:00Z' }
    for (let i = 2; i <= 1001; i++) rateLimitStore.set(String(i), dummyInfo)
    expect(rateLimitStore.size).toBe(1000)

    // A successful GET for our session (tokenId=1) triggers setRateLimit(1, …).
    // Since rateLimitStore.size(1000) >= 1000 AND !has(1), it evicts the oldest (2).
    await request(app)
      .get('/api/admin/accounts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(rateLimitStore.size).toBe(1000)
    expect(rateLimitStore.has('2')).toBe(false) // evicted
    expect(rateLimitStore.has(tokenId)).toBe(true) // new entry added
  })
})

describe('safeId — path traversal guard', () => {
  it('rejects an id containing a path separator with a 502 (generic error path)', async () => {
    const res = await request(app)
      .get('/api/admin/accounts/123%2F..%2Fetc')
      .set('Cookie', cookie)
    expect(res.status).toBe(502)
    expect(res.body.error).toBe('Invalid ID')
  })

  // A raw client (e.g. curl --path-as-is) can deliver a bare dot segment as
  // the id; supertest would normalise it away, so send it over plain http.
  it.each(['..', '.'])('rejects a raw "%s" path segment without calling Mastodon', async (id) => {
    mockInstanceFetch.mockClear()
    const http = await import('node:http')
    const server = app.listen(0)
    try {
      const { port } = server.address() as { port: number }
      const body = await new Promise<string>((resolve, reject) => {
        http.get({ port, path: `/api/statuses/${id}`, headers: { Cookie: cookie } }, r => {
          let data = ''
          r.on('data', c => { data += c })
          r.on('end', () => resolve(data))
        }).on('error', reject)
      })
      expect(JSON.parse(body).error).toBe('Invalid ID')
      expect(mockInstanceFetch).not.toHaveBeenCalled()
    } finally {
      server.close()
    }
  })

  it.each(['1%2E%2E', '12%3F', 'abc%23', 'a.b'])('rejects %s without calling Mastodon', async (id) => {
    mockInstanceFetch.mockClear()
    const res = await request(app).get(`/api/statuses/${id}`).set('Cookie', cookie)
    expect(res.body.error).toBe('Invalid ID')
    expect(mockInstanceFetch).not.toHaveBeenCalled()
  })

  it('accepts numeric Mastodon ids and alphanumeric fork ids', async () => {
    mockInstanceFetch.mockResolvedValue({ status: 200, ok: true, headers: { get: () => null }, json: async () => ({}) })
    for (const id of ['109876543210987654', 'AbC123xyz']) {
      const res = await request(app).get(`/api/statuses/${id}`).set('Cookie', cookie)
      expect(res.status, id).toBe(200)
    }
  })
})

describe('generic upstream failure', () => {
  it('forwards the upstream status and message on a non-2xx, non-429 response', async () => {
    mockInstanceFetch.mockResolvedValue({
      status: 500,
      ok: false,
      headers: { get: () => null },
      text: async () => 'internal error',
    })
    const res = await request(app)
      .get('/api/admin/accounts')
      .set('Cookie', cookie)
    expect(res.status).toBe(500)
    expect(res.body.error).toBe('Mastodon API error 500')
  })

  it('appends the upstream JSON error detail when Mastodon returns one', async () => {
    mockInstanceFetch.mockResolvedValue({
      status: 422,
      ok: false,
      headers: { get: () => null },
      text: async () => JSON.stringify({ error: 'Validation failed: Ip has already been taken' }),
    })
    const res = await request(app)
      .get('/api/admin/accounts')
      .set('Cookie', cookie)
    expect(res.status).toBe(422)
    expect(res.body.error).toBe('Mastodon API error 422: Validation failed: Ip has already been taken')
  })

  // Regression test: a moderator-scoped token hitting an admin-only endpoint
  // gets a plain 403 from Mastodon. That must reach the client as a real 403
  // — not our own 502 — so the frontend's existing "you don't have
  // permission" handling (and the CDN in front of it) treat it as an
  // ordinary client error instead of an upstream failure.
  it('forwards a plain 403 from Mastodon (insufficient role) as a 403, not 502', async () => {
    mockInstanceFetch.mockResolvedValue({
      status: 403,
      ok: false,
      headers: { get: () => null },
      text: async () => JSON.stringify({ error: 'This action is outside the authorized scope of the application' }),
    })
    const res = await request(app)
      .get('/api/admin/accounts')
      .set('Cookie', cookie)
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('Mastodon API error 403: This action is outside the authorized scope of the application')
  })
})

describe('GET /api/admin/accounts — query building', () => {
  it('clamps limit to the 1-200 range and forwards recognized filters', async () => {
    mockSuccessResponse([])
    await request(app)
      .get('/api/admin/accounts?limit=9999&local=true&username=alice&order=new')
      .set('Cookie', cookie)
    const [url] = mockInstanceFetch.mock.calls[0] as [string]
    expect(url).toContain('limit=200')
    expect(url).toContain('local=true')
    expect(url).toContain('username=alice')
    expect(url).toContain('order=new')
  })

  it('drops an order value outside the allowed set', async () => {
    mockSuccessResponse([])
    await request(app)
      .get('/api/admin/accounts?order=bogus')
      .set('Cookie', cookie)
    const [url] = mockInstanceFetch.mock.calls[0] as [string]
    expect(url).not.toContain('order=')
  })

  it('defaults limit to 20 when absent or non-numeric', async () => {
    mockSuccessResponse([])
    await request(app).get('/api/admin/accounts?limit=notanumber').set('Cookie', cookie)
    const [url] = mockInstanceFetch.mock.calls[0] as [string]
    expect(url).toContain('limit=20')
  })

  it('forwards every recognized filter, and nothing else', async () => {
    mockSuccessResponse([])
    const filters = { max_id: '99', remote: 'true', active: 'true', pending: 'true', disabled: 'true', silenced: 'true', suspended: 'true', display_name: 'Al', by_domain: 'spam.example', email: 'a@b.c' }
    await request(app).get('/api/admin/accounts').query({ ...filters, staff: 'true', ip: '1.2.3.4' }).set('Cookie', cookie)
    const params = new URL((mockInstanceFetch.mock.calls[0] as [string])[0]).searchParams
    for (const [key, value] of Object.entries(filters)) expect(params.get(key), key).toBe(value)
    expect(params.has('staff')).toBe(false)
    expect(params.has('ip')).toBe(false)
  })

  it('raises a limit below 1 to 1', async () => {
    mockSuccessResponse([])
    await request(app).get('/api/admin/accounts?limit=-5').set('Cookie', cookie)
    expect((mockInstanceFetch.mock.calls[0] as [string])[0]).toContain('limit=1')
  })
})

describe('paginated admin lists', () => {
  function mockPage(body: unknown, link: string | null) {
    mockInstanceFetch.mockResolvedValue({
      status: 200, ok: true, json: async () => body,
      headers: { get: (name: string) => name === 'link' ? link : null },
    })
  }

  it('reads the next page\'s max_id from Mastodon\'s Link header', async () => {
    mockPage([{ id: '1' }], '<https://test.social/api/v1/admin/accounts?max_id=42&limit=20>; rel="next", <https://test.social/api/v1/admin/accounts?min_id=50>; rel="prev"')
    const res = await request(app).get('/api/admin/accounts').set('Cookie', cookie)
    expect(res.body).toEqual({ data: [{ id: '1' }], nextMaxId: '42' })
  })

  it('finds rel="next" when it isn\'t listed first', async () => {
    mockPage([], '<https://test.social/x?min_id=50>; rel="prev", <https://test.social/x?max_id=7>; rel="next"')
    const res = await request(app).get('/api/admin/accounts').set('Cookie', cookie)
    expect(res.body.nextMaxId).toBe('7')
  })

  it.each([
    ['no Link header', null],
    ['only a previous page', '<https://test.social/x?min_id=50>; rel="prev"'],
    ['an unparseable next URL', '<not a url>; rel="next"'],
  ])('reports no next page with %s', async (_label, link) => {
    mockPage([], link)
    const res = await request(app).get('/api/admin/accounts').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.nextMaxId).toBeNull()
  })

  it.each(['/api/admin/reports', '/api/admin/domain_blocks', '/api/admin/email_domain_blocks', '/api/admin/ip_blocks'])(
    '%s pages with max_id and clamps its limit', async (path) => {
      mockPage([], '<https://test.social/x?max_id=3>; rel="next"')
      const res = await request(app).get(`${path}?max_id=10&limit=5000`).set('Cookie', cookie)
      const params = new URL((mockInstanceFetch.mock.calls[0] as [string])[0]).searchParams
      expect(params.get('max_id')).toBe('10')
      expect(params.get('limit')).toBe('200')
      expect(res.body.nextMaxId).toBe('3')
    },
  )
})

describe('GET /api/admin/accounts/:id', () => {
  it('proxies to the admin accounts show endpoint', async () => {
    mockSuccessResponse({ id: '42', username: 'alice' })
    const res = await request(app).get('/api/admin/accounts/42').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.username).toBe('alice')
    const [url] = mockInstanceFetch.mock.calls[0] as [string]
    expect(url).toContain('/api/v1/admin/accounts/42')
  })
})

describe('POST /api/admin/accounts/:id/action — scanner action recording', () => {
  it.each([
    ['suspend', 'suspended'],
    ['silence', 'silenced'],
    ['disable', 'frozen'],
    ['sensitive', 'sensitized'],
  ] as const)('records a %s action as %s with source=admin', async (type, dbAction) => {
    mockSuccessResponse({ id: '77', username: 'bob' })
    const res = await request(app)
      .post('/api/admin/accounts/77/action')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ type, username: 'bob' })
    expect(res.status).toBe(200)
    const row = rawDb.prepare(
      'SELECT action, source, username, actor_username FROM scanner_actions WHERE account_id = ? ORDER BY id DESC LIMIT 1'
    ).get('77') as { action: string; source: string; username: string; actor_username: string | null }
    expect(row.action).toBe(dbAction)
    expect(row.source).toBe('admin')
    expect(row.username).toBe('bob')
  })

  it('does not record a scanner action for type "none"', async () => {
    mockSuccessResponse({ id: '78', username: 'carol' })
    await request(app)
      .post('/api/admin/accounts/78/action')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ type: 'none', username: 'carol' })
    const row = rawDb.prepare('SELECT 1 FROM scanner_actions WHERE account_id = ?').get('78')
    expect(row).toBeUndefined()
  })

  it('falls back to the Mastodon response username when the body omits one', async () => {
    mockSuccessResponse({ id: '79', username: 'from-response' })
    await request(app)
      .post('/api/admin/accounts/79/action')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ type: 'suspend' })
    const row = rawDb.prepare('SELECT username FROM scanner_actions WHERE account_id = ?').get('79') as { username: string }
    expect(row.username).toBe('from-response')
  })
})

describe('actions taken from dry-run results', () => {
  async function remember(accountId: string): Promise<string> {
    const { rememberDryRun } = await import('../dry-run-scores.js')
    return rememberDryRun(instanceId, [{
      account_id: accountId, score: 42, raw_score: 40, reasons: ['Bio added within 1 min (+10)'], ip_country_code: 'NL',
      dns: null, ip_reputation: null, email_reputation: null,
    } as unknown as import('../scanner-types.js').DryRunEntry])
  }
  const logged = (accountId: string) => rawDb.prepare(
    'SELECT score, raw_score, scan_reasons, scan_ip_country FROM scanner_actions WHERE account_id = ? ORDER BY id DESC LIMIT 1'
  ).get(accountId) as { score: number | null; raw_score: number | null; scan_reasons: string | null; scan_ip_country: string | null }

  it("logs the server's copy of the dry run's reasons, and doesn't forward the ref", async () => {
    const ref = await remember('dr1')
    mockSuccessResponse({ id: 'dr1', username: 'bob' })
    await request(app).post('/api/admin/accounts/dr1/action')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ type: 'silence', scores_ref: ref })
    expect(logged('dr1')).toEqual({ score: 42, raw_score: 40, scan_reasons: '["Bio added within 1 min (+10)"]', scan_ip_country: 'NL' })
    const post = mockInstanceFetch.mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(JSON.parse(post[1].body)).toEqual({ type: 'silence' })
  })

  it('logs them for reject too', async () => {
    const ref = await remember('dr2')
    mockSuccessResponse({ id: 'dr2', username: 'bob' })
    await request(app).post('/api/admin/accounts/dr2/reject')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ scores_ref: ref })
    expect(logged('dr2').scan_reasons).toBe('["Bio added within 1 min (+10)"]')
  })

  it('logs no reasons without a ref, or with the old flag', async () => {
    await remember('dr3')
    for (const body of [{ type: 'silence' }, { type: 'silence', from_dry_run: true }]) {
      mockSuccessResponse({ id: 'dr3', username: 'bob' })
      await request(app).post('/api/admin/accounts/dr3/action')
        .set('Cookie', cookie).set('x-requested-with', 'test')
        .send(body)
      expect(logged('dr3')).toEqual({ score: null, raw_score: null, scan_reasons: null, scan_ip_country: null })
    }
  })

  it('logs no reasons when the given run did not score the account', async () => {
    const ref = await remember('other')
    mockSuccessResponse({ id: 'dr4', username: 'bob' })
    await request(app).post('/api/admin/accounts/dr4/action')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ type: 'silence', scores_ref: ref })
    expect(logged('dr4').scan_reasons).toBeNull()
  })

  it("logs the given run's reasons, not a later run's", async () => {
    const ref = await remember('dr5')
    const { rememberDryRun } = await import('../dry-run-scores.js')
    rememberDryRun(instanceId, [{ account_id: 'dr5', score: 99, raw_score: 99, reasons: ['later'] } as unknown as import('../scanner-types.js').DryRunEntry])
    mockSuccessResponse({ id: 'dr5', username: 'bob' })
    await request(app).post('/api/admin/accounts/dr5/action')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ type: 'silence', scores_ref: ref })
    expect(logged('dr5').score).toBe(42)
  })
})

describe('approve/reject/unsuspend/unsilence — scanner action recording', () => {
  it.each([
    ['approve', 'approved'],
    ['reject', 'rejected'],
    ['unsuspend', 'unsuspended'],
    ['unsilence', 'unsilenced'],
  ] as const)('POST .../%s records %s with source=admin', async (route, dbAction) => {
    mockSuccessResponse({ id: `id-${route}`, username: 'target-user' })
    const res = await request(app)
      .post(`/api/admin/accounts/id-${route}/${route}`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ username: 'target-user' })
    expect(res.status).toBe(200)
    const row = rawDb.prepare(
      'SELECT action, source, username FROM scanner_actions WHERE account_id = ? ORDER BY id DESC LIMIT 1'
    ).get(`id-${route}`) as { action: string; source: string; username: string }
    expect(row.action).toBe(dbAction)
    expect(row.source).toBe('admin')
    expect(row.username).toBe('target-user')
  })
})

describe('unsuspend/unsilence — retracting what the scanner stored', () => {
  const recordReversed = vi.fn(async () => {})
  beforeAll(async () => {
    const { setScannerScoringHook } = await import('../scanner-hooks.js')
    setScannerScoringHook({ scoreBatch: async () => new Map(), recordReversed })
  })

  async function scannerActioned(accountId: string, action: 'suspended' | 'silenced') {
    const instanceId = (rawDb.prepare('SELECT instance_id FROM tokens WHERE id = ?').get(tokenId) as { instance_id: string }).instance_id
    rawDb.prepare("INSERT INTO scanner_actions (instance_id, account_id, action, source, actioned_at) VALUES (?, ?, ?, 'scanner', unixepoch())")
      .run(instanceId, accountId, action)
  }
  async function adminLogged(accountId: string, action: string) {
    const instanceId = (rawDb.prepare('SELECT instance_id FROM tokens WHERE id = ?').get(tokenId) as { instance_id: string }).instance_id
    rawDb.prepare("INSERT INTO scanner_actions (instance_id, account_id, action, source, actioned_at) VALUES (?, ?, ?, 'admin', unixepoch())")
      .run(instanceId, accountId, action)
  }
  const post = (accountId: string, route: 'unsuspend' | 'unsilence') =>
    request(app).post(`/api/admin/accounts/${accountId}/${route}`).set('Cookie', cookie).set('x-requested-with', 'test')

  it.each([['unsuspend', 'suspended'], ['unsilence', 'silenced']] as const)('retracts when %s undoes the scanner\'s %s', async (route, action) => {
    mockSuccessResponse({ id: `r-${route}`, username: 'bot' })
    await scannerActioned(`r-${route}`, action)
    await post(`r-${route}`, route)
    expect(recordReversed).toHaveBeenCalledWith(expect.objectContaining({ accountIds: [`r-${route}`] }))
  })

  // Mastodon answers with the account as it now stands.
  it('leaves it alone when unsilencing an account the scanner suspended', async () => {
    mockSuccessResponse({ id: 'r-still-suspended', username: 'bot', suspended: true, silenced: false })
    await scannerActioned('r-still-suspended', 'suspended')
    await post('r-still-suspended', 'unsilence')
    expect(recordReversed).not.toHaveBeenCalled()
  })

  it('leaves it alone when someone suspended the account after the scanner silenced it', async () => {
    mockSuccessResponse({ id: 'r-admin-later', username: 'bot', suspended: true, silenced: false })
    await scannerActioned('r-admin-later', 'silenced')
    await adminLogged('r-admin-later', 'suspended')
    await post('r-admin-later', 'unsilence')
    expect(recordReversed).not.toHaveBeenCalled()
  })

  it('retracts once the account is clear, whatever a moderator logged in between', async () => {
    mockSuccessResponse({ id: 'r-cleared', username: 'bot', suspended: false, silenced: false, disabled: false })
    await scannerActioned('r-cleared', 'silenced')
    for (const action of ['suspended', 'unsuspended', 'approved']) await adminLogged('r-cleared', action)
    await post('r-cleared', 'unsilence')
    expect(recordReversed).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['r-cleared'] }))
  })

})

describe('recorded username comes from Mastodon, not the request body', () => {
  function respond(body: unknown, status = 200) {
    return { status, ok: status < 400, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } }
  }

  // GET = the lookup; the mutation answers with `mutationBody`.
  function scriptAccount(realUsername: string, mutationBody: unknown = {}) {
    mockInstanceFetch.mockImplementation(async (_url: string, init?: { method?: string }) =>
      (init?.method ?? 'GET') === 'GET' ? respond({ id: '90', username: realUsername }) : respond(mutationBody))
  }

  const recorded = (accountId: string) =>
    (rawDb.prepare('SELECT username FROM scanner_actions WHERE account_id = ? ORDER BY id DESC LIMIT 1').get(accountId) as { username: string | null }).username

  it('ignores a forged username on an account action', async () => {
    scriptAccount('actual-target')
    await request(app).post('/api/admin/accounts/90/action')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ type: 'suspend', username: 'someone-else' })
    expect(recorded('90')).toBe('actual-target')
    // and the body field is not forwarded to Mastodon either
    const post = mockInstanceFetch.mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(JSON.parse(post[1].body)).toEqual({ type: 'suspend' })
  })

  it.each(['approve', 'reject', 'unsuspend', 'unsilence'] as const)('ignores a forged username on %s', async (route) => {
    scriptAccount('actual-target', { id: '90', username: 'actual-target' })
    await request(app).post(`/api/admin/accounts/90/${route}`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ username: 'someone-else' })
    expect(recorded('90')).toBe('actual-target')
  })

  it('still names a rejected account, whose username Mastodon clears in the response', async () => {
    scriptAccount('actual-target', { id: '91', username: '' })
    await request(app).post('/api/admin/accounts/91/reject').set('Cookie', cookie).set('x-requested-with', 'test').send({})
    expect(recorded('91')).toBe('actual-target')
  })

  it('looks the account up before changing it', async () => {
    scriptAccount('actual-target')
    await request(app).post('/api/admin/accounts/92/reject').set('Cookie', cookie).set('x-requested-with', 'test').send({})
    const methods = mockInstanceFetch.mock.calls.map(([, init]) => init?.method ?? 'GET')
    expect(methods).toEqual(['GET', 'POST'])
  })

  it('records no name rather than the body value when the lookup fails', async () => {
    mockInstanceFetch.mockImplementation(async (_url: string, init?: { method?: string }) =>
      (init?.method ?? 'GET') === 'GET' ? respond({ error: 'nope' }, 404) : respond({}))
    await request(app).post('/api/admin/accounts/93/action')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ type: 'silence', username: 'someone-else' })
    expect(recorded('93')).toBeNull()
  })
})

describe('Admin Reports', () => {
  it('GET /api/admin/reports forwards resolved/max_id/target_account_id', async () => {
    mockSuccessResponse([])
    await request(app)
      .get('/api/admin/reports?resolved=true&max_id=abc&target_account_id=42')
      .set('Cookie', cookie)
    const [url] = mockInstanceFetch.mock.calls[0] as [string]
    expect(url).toContain('resolved=true')
    expect(url).toContain('max_id=abc')
    expect(url).toContain('target_account_id=42')
  })

  it('GET /api/admin/reports/:id proxies to the show endpoint', async () => {
    mockSuccessResponse({ id: '5' })
    const res = await request(app).get('/api/admin/reports/5').set('Cookie', cookie)
    expect(res.status).toBe(200)
    const [url] = mockInstanceFetch.mock.calls[0] as [string]
    expect(url).toContain('/api/v1/admin/reports/5')
  })

  it('POST /api/admin/reports/:id/resolve proxies through', async () => {
    mockSuccessResponse({ id: '5', action_taken: true })
    const res = await request(app)
      .post('/api/admin/reports/5/resolve')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
  })

  it('POST /api/admin/reports/:id/reopen proxies through', async () => {
    mockSuccessResponse({ id: '5', action_taken: false })
    const res = await request(app)
      .post('/api/admin/reports/5/reopen')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
  })

  it('PUT /api/admin/reports/:id forwards the body', async () => {
    mockSuccessResponse({ id: '5', category: 'spam' })
    const res = await request(app)
      .put('/api/admin/reports/5')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ category: 'spam' })
    expect(res.status).toBe(200)
    expect(res.body.category).toBe('spam')
  })
})

describe('Statuses', () => {
  it('GET /api/statuses/:id proxies through', async () => {
    mockSuccessResponse({ id: 's1' })
    const res = await request(app).get('/api/statuses/s1').set('Cookie', cookie)
    expect(res.status).toBe(200)
  })

  it('DELETE /api/statuses/:id proxies through (requires write:statuses scope)', async () => {
    mockSuccessResponse({})
    const { seedSession } = await import('../test-helpers.js')
    const withWriteStatuses = await seedSession({
      instanceUrl: 'https://write-statuses.social',
      scope: 'admin:read admin:write write:statuses',
    })
    const res = await request(app)
      .delete('/api/statuses/s1')
      .set('Cookie', withWriteStatuses.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
  })
})

describe.each([
  ['domain_blocks', 'domain_blocks'],
  ['domain_allows', 'domain_allows'],
  ['email_domain_blocks', 'email_domain_blocks'],
  ['ip_blocks', 'ip_blocks'],
])('%s CRUD passthrough', (routeSegment, apiSegment) => {
  it(`GET /api/admin/${routeSegment} proxies through`, async () => {
    mockSuccessResponse([])
    const res = await request(app).get(`/api/admin/${routeSegment}`).set('Cookie', cookie)
    expect(res.status).toBe(200)
    const [url] = mockInstanceFetch.mock.calls[0] as [string]
    expect(url).toContain(`/api/v1/admin/${apiSegment}`)
  })

  it(`POST /api/admin/${routeSegment} forwards the body`, async () => {
    mockSuccessResponse({ id: '1' })
    const res = await request(app)
      .post(`/api/admin/${routeSegment}`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ domain: 'spam.example' })
    expect(res.status).toBe(200)
  })

  it(`DELETE /api/admin/${routeSegment}/:id proxies through`, async () => {
    mockSuccessResponse({})
    const res = await request(app)
      .delete(`/api/admin/${routeSegment}/1`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
  })
})

describe('Instance info, measures, and rate-limits', () => {
  it('GET /api/v2/instance proxies through', async () => {
    mockSuccessResponse({ domain: 'test.social' })
    const res = await request(app).get('/api/v2/instance').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.domain).toBe('test.social')
  })

  it('POST /api/admin/measures forwards the body', async () => {
    mockSuccessResponse([{ key: 'active_users', total: 10 }])
    const res = await request(app)
      .post('/api/admin/measures')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ keys: ['active_users'] })
    expect(res.status).toBe(200)
  })

  it('GET /api/rate-limits returns null when nothing has been recorded yet for this token', async () => {
    const res = await request(app).get('/api/rate-limits').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body).toBeNull()
  })

  it('GET /api/rate-limits returns the stored info after a request populates it', async () => {
    mockSuccessResponse([])
    await request(app).get('/api/admin/accounts').set('Cookie', cookie)
    const res = await request(app).get('/api/rate-limits').set('Cookie', cookie)
    expect(res.body.limit).toBe(300)
    expect(res.body.remaining).toBe(299)
  })
})
