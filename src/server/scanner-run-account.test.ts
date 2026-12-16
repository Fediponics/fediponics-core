import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'node:crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')
// instanceFetch (ssrf.ts) uses undici's hardenedFetch which bypasses vi.stubGlobal('fetch').
// Setting ALLOW_TEST_INSTANCE makes instanceFetch fall back to globalThis.fetch for the
// test URL, so our vi.stubGlobal stub intercepts those calls.
process.env.ALLOW_TEST_INSTANCE = 'https://example.social'

// Mock the entire DNS/RDAP module so no real network calls happen during scoring.
vi.mock('./scanner-dns.js', () => ({
  checkDomainMx: vi.fn().mockResolvedValue({
    domain: 'example.social', hasMx: true, delegatesToDisposable: false,
    records: [], spf: 'none', dmarc: 'none', rdap: null,
  }),
  checkDomainRdap: vi.fn().mockResolvedValue(null),
  checkDomainHttps: vi.fn().mockResolvedValue(true),
  checkStopForumSpam: vi.fn().mockResolvedValue(0),
  checkGravatar: vi.fn().mockResolvedValue(false),
  checkTorExitNode: vi.fn().mockResolvedValue(false),
  checkIpqsEmail: vi.fn().mockResolvedValue(null),
  checkIpqsIp: vi.fn().mockResolvedValue(null),
  checkAbuseIpdbIp: vi.fn().mockResolvedValue(null),
  registeredDomain: vi.fn((d: string) => d),
  parseRdapResponse: vi.fn().mockReturnValue(null),
}))

// Lenient fetch mock: scripted routes win; everything else returns 200 with {}
// so unrelated network paths (RDAP, etc.) don't throw.
function mockFetch(routes: Array<{ match: string; status: number; body?: unknown }>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    const hit = routes.find(r => url.includes(r.match))
    const { status, body } = hit ?? { status: 200, body: {} }
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: (h: string) => h === 'x-ratelimit-remaining' ? '300' : null },
      json: () => Promise.resolve(body ?? {}),
      text: () => Promise.resolve(''),
    } as unknown as Response
  })
}

const localAccount = {
  id: '12345',
  username: 'localuser',
  domain: null,
  email: 'localuser@example.social',
  created_at: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
  ip: '93.184.216.34',
  ips: [{ ip: '93.184.216.34', used_at: new Date().toISOString() }],
  confirmed: true,
  suspended: false,
  silenced: false,
  disabled: false,
  approved: true,
  invite_request: null,
  invited_by_account: null,
  account: {
    display_name: 'Local User',
    note: '',
    avatar: 'https://example.social/avatar.jpg',
    header: 'https://example.social/header.jpg',
    bot: false,
    fields: [],
    followers_count: 0,
    following_count: 0,
    statuses_count: 0,
    created_at: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
    last_status_at: null,
  },
}

// A remote (federated) account — the whole reason runScanForAccountId looks
// accounts up by id via GET /admin/accounts/:id instead of reusing
// runScanByHandles' local=true username search, which can never find these.
const remoteAccount = {
  ...localAccount,
  id: '67890',
  username: 'remoteuser',
  domain: 'other.social',
  email: 'remoteuser@other.social',
}

async function setup() {
  vi.resetModules()
  const { initEncryption, encrypt } = await import('./encryption.js')
  initEncryption()
  const db = await import('./db/index.js')
  const rawDb = db.default

  const instanceId = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(instanceId, 'https://example.social', 'cid', 'csec')

  const { tokenContext } = await import('./db/encryption-contexts.js')
  const tokenId = globalThis.crypto.randomUUID()
  rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)').run(tokenId, instanceId, encrypt('test-token', tokenContext(tokenId)), 'Bearer', 'read write admin:read admin:write')
  db.setScannerPreferredToken(instanceId, tokenId)

  const { runScanForAccountId } = await import('./scanner.js')
  return { db, instanceId, runScanForAccountId }
}

// The promise in the legal documents, end to end: a signal added after an
// instance's baseline is not scored for it, while a new instance gets it.
describe('scoring follows the instance\'s signal baseline', () => {
  beforeEach(() => vi.unstubAllGlobals())

  const digitsAccount = { ...localAccount, username: 'digits123456', email: 'digits123456@example.social' }
  const trailingDigitsReason = (reasons: string[]) => reasons.some((r) => r.startsWith('Username ends with 6+ digits'))
  const scan = async (setUpRow: (rawDb: Awaited<ReturnType<typeof setup>>['db']['default'], id: string) => void) => {
    const { db, instanceId, runScanForAccountId } = await setup()
    const tokenId = db.getScannerPreferredTokenId(instanceId)
    setUpRow(db.default, instanceId)
    // Recreates a deleted row with today's defaults, as a new instance would get.
    db.setScannerPreferredToken(instanceId, tokenId)
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: `/api/v1/admin/accounts/${digitsAccount.id}`, status: 200, body: digitsAccount },
    ]))
    return (await runScanForAccountId(instanceId, digitsAccount.id)).preview[0].reasons
  }

  it('scores the signal for an instance created with today\'s defaults', async () => {
    const reasons = await scan((rawDb, id) => rawDb.prepare('DELETE FROM bot_scanner_config WHERE instance_id = ?').run(id))
    expect(trailingDigitsReason(reasons)).toBe(true)
  })

  it('does not score it for an instance whose baseline predates it', async () => {
    const { DEFAULT_USERNAME_SIGNALS } = await import('../shared/scanner-signal-configs.js')
    const { trailingDigits: _added, ...older } = DEFAULT_USERNAME_SIGNALS
    const reasons = await scan((rawDb, id) => rawDb.prepare(
      `INSERT INTO bot_scanner_config (instance_id, signal_baseline) VALUES (?, ?)
       ON CONFLICT (instance_id) DO UPDATE SET signal_baseline = excluded.signal_baseline`
    ).run(id, JSON.stringify({ username_signals: older })))
    expect(trailingDigitsReason(reasons)).toBe(false)
  })
})

describe('runScanForAccountId', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it('scores a local account looked up by id', async () => {
    const { instanceId, runScanForAccountId } = await setup()
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: `/api/v1/admin/accounts/${localAccount.id}`, status: 200, body: localAccount },
    ]))

    const result = await runScanForAccountId(instanceId, localAccount.id)

    expect(result.dry_run).toBe(true)
    expect(result.checked).toBe(1)
    expect(result.preview).toHaveLength(1)
    expect(result.preview[0].account_id).toBe(localAccount.id)
    expect(result.preview[0].username).toBe('localuser')
  })

  it('scores a remote account looked up by id (unlike run-handles, which is local-only)', async () => {
    const { instanceId, runScanForAccountId } = await setup()
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: `/api/v1/admin/accounts/${remoteAccount.id}`, status: 200, body: remoteAccount },
    ]))

    const result = await runScanForAccountId(instanceId, remoteAccount.id)

    expect(result.checked).toBe(1)
    expect(result.preview[0].account_id).toBe(remoteAccount.id)
    expect(result.preview[0].domain).toBe('other.social')
  })

  it('warns that cross-account signals are unavailable for a single-account check', async () => {
    const { instanceId, runScanForAccountId } = await setup()
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: `/api/v1/admin/accounts/${localAccount.id}`, status: 200, body: localAccount },
    ]))

    const result = await runScanForAccountId(instanceId, localAccount.id)

    expect(result.warnings).toBeDefined()
    expect(result.warnings!.join(' ')).toMatch(/single-account/i)
  })

  it('returns a service error when the account is not found', async () => {
    const { instanceId, runScanForAccountId } = await setup()
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts/nonexistent', status: 404, body: {} },
    ]))

    const result = await runScanForAccountId(instanceId, 'nonexistent')

    expect(result.checked).toBe(0)
    expect(result.preview).toHaveLength(0)
    expect(result.service_errors?.[0]).toMatch(/Account lookup failed/)
  })

  it('still scores the account when the /instance info lookup fails (best-effort)', async () => {
    const { instanceId, runScanForAccountId } = await setup()
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 500, body: {} },
      { match: `/api/v1/admin/accounts/${localAccount.id}`, status: 200, body: localAccount },
    ]))

    const result = await runScanForAccountId(instanceId, localAccount.id)

    expect(result.checked).toBe(1)
    expect(result.preview[0].account_id).toBe(localAccount.id)
  })

  it('reports a 429 as rate limited and pauses the scheduled scanner', async () => {
    const { instanceId, runScanForAccountId } = await setup()
    const { getState } = await import('./scanner-state.js')
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 429, body: {} },
      { match: `/api/v1/admin/accounts/${localAccount.id}`, status: 200, body: localAccount },
    ]))

    const result = await runScanForAccountId(instanceId, localAccount.id)

    expect(result.error).toMatch(/429.*window resets/)
    expect(getState(instanceId).rateLimitedUntil).not.toBeNull()
  })

  it('treats a 429 from the account lookup the same way', async () => {
    const { instanceId, runScanForAccountId } = await setup()
    const { getState } = await import('./scanner-state.js')
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: `/api/v1/admin/accounts/${localAccount.id}`, status: 429, body: {} },
    ]))

    const result = await runScanForAccountId(instanceId, localAccount.id)

    expect(result.error).toMatch(/429/)
    expect(getState(instanceId).rateLimitedUntil).not.toBeNull()
  })

  it('predicts no action for an account an admin reinstated, as runScan would', async () => {
    const { db, instanceId, runScanForAccountId } = await setup()
    db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true })
    await db.recordScannerAction({ instanceId, accountId: localAccount.id, action: 'silenced', source: 'scanner', username: localAccount.username, score: 95, notify: false })
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: `/api/v1/admin/accounts/${localAccount.id}`, status: 200, body: localAccount },
    ]))

    const result = await runScanForAccountId(instanceId, localAccount.id)

    expect(result.actioned).toBe(0)
    expect(result.preview[0].predicted_action).toBe('none')
    expect(result.preview[0].reasons).toEqual(expect.arrayContaining([expect.stringContaining('manually reinstated by an admin')]))
  })

  it('returns a service error when the instance has no authenticated token', async () => {
    vi.resetModules()
    const { initEncryption } = await import('./encryption.js')
    initEncryption()
    const db = await import('./db/index.js')
    const instanceId = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(instanceId, 'https://no-token.social', 'cid', 'csec')
    const { runScanForAccountId, NO_SCANNER_ACCOUNT } = await import('./scanner.js')

    const result = await runScanForAccountId(instanceId, '1')

    expect(result.service_errors).toEqual([NO_SCANNER_ACCOUNT])
  })

  it('returns a service error for an unknown instance id', async () => {
    const { runScanForAccountId } = await setup()
    const result = await runScanForAccountId('999999', '1')
    expect(result.service_errors).toEqual(['Instance not found'])
  })

  it('short-circuits without any network calls when bot scanning is globally disabled', async () => {
    const { db, instanceId, runScanForAccountId } = await setup()
    db.setAppSetting('bot_scanner_disabled', 'true')
    const fetchMock = mockFetch([])
    vi.stubGlobal('fetch', fetchMock)

    const result = await runScanForAccountId(instanceId, localAccount.id)

    expect(result.checked).toBe(0)
    expect(result.service_errors?.[0]).toMatch(/disabled by the app administrator/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('POST /api/scanner/run-account/:accountId', () => {
  beforeEach(() => vi.unstubAllGlobals())

  async function loadRoute() {
    vi.resetModules()
    const { initEncryption } = await import('./encryption.js')
    initEncryption()
    const { buildTestApp, seedSession } = await import('./test-helpers.js')
    const db = await import('./db/index.js')
    const app = buildTestApp()
    // instance_url must match ALLOW_TEST_INSTANCE so instanceFetch falls back to
    // the stubbed global fetch instead of making a real request.
    const { instanceId, cookie } = await seedSession({ instanceUrl: 'https://example.social' })
    return { app, db, instanceId, cookie }
  }

  it('rejects an account id containing path-breaking characters', async () => {
    const { app, cookie } = await loadRoute()
    const res = await request(app)
      .post('/api/scanner/run-account/..%2Fetc')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(400)
  })

  it('returns the scan result for a valid account id', async () => {
    const { app, cookie } = await loadRoute()
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: `/api/v1/admin/accounts/${localAccount.id}`, status: 200, body: localAccount },
    ]))

    const res = await request(app)
      .post(`/api/scanner/run-account/${localAccount.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(200)
    expect(res.body.preview[0].account_id).toBe(localAccount.id)
  })

  it('returns 409 when a scan is already in progress for the instance', async () => {
    const { app, instanceId, cookie } = await loadRoute()
    const { getState } = await import('./scanner-state.js')
    getState(instanceId).isDryRunning = true

    const res = await request(app)
      .post(`/api/scanner/run-account/${localAccount.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(409)
  })

  it('debounces back-to-back requests with a 429', async () => {
    const { app, cookie } = await loadRoute()
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: `/api/v1/admin/accounts/${localAccount.id}`, status: 200, body: localAccount },
    ]))

    const first = await request(app)
      .post(`/api/scanner/run-account/${localAccount.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
    expect(first.status).toBe(200)

    const second = await request(app)
      .post(`/api/scanner/run-account/${localAccount.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
    expect(second.status).toBe(429)
  })
})
