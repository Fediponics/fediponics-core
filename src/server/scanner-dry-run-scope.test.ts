import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')
// Lets instanceFetch fall back to the stubbed global fetch for this URL.
process.env.ALLOW_TEST_INSTANCE = 'https://example.social'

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

const DAY = 24 * 3600 * 1000
const dayAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10)

function makeAccount(id: string, overrides: { confirmed?: boolean; approved?: boolean; ageDays?: number; ip?: string } = {}) {
  const createdAt = new Date(Date.now() - (overrides.ageDays ?? 2) * DAY).toISOString()
  const ip = overrides.ip ?? `93.184.${id}.34`
  return {
    id, username: `user${id}`, domain: null, email: `user${id}@example.social`, created_at: createdAt,
    ip, ips: [{ ip, used_at: new Date().toISOString() }],
    confirmed: overrides.confirmed ?? true, suspended: false, silenced: false, disabled: false,
    approved: overrides.approved ?? true, invite_request: null, invited_by_account: null,
    account: {
      display_name: `User ${id}`, note: '', avatar: 'https://example.social/avatar.jpg', header: 'https://example.social/header.jpg',
      bot: false, fields: [], followers_count: 0, following_count: 0, statuses_count: 0,
      created_at: createdAt, last_status_at: null,
    },
  }
}

const REAL_RUN_LISTING = /accounts\?local=true&order=new&limit=80$/

// `listed` for the plain newest-80 listing, `narrowed` for any other; records URLs.
function stubMastodon(listed: object[], narrowed: object[] = []) {
  const urls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    urls.push(url)
    const body = url.includes('admin/accounts?limit=1') ? []
      : url.includes('/api/v1/instance') ? { languages: ['en'] }
      : url.includes('/api/v1/admin/accounts') ? (REAL_RUN_LISTING.test(url) ? listed : narrowed)
      : {}
    return {
      status: 200, ok: true,
      headers: { get: (h: string) => h === 'x-ratelimit-remaining' ? '300' : h === 'x-ratelimit-limit' ? '300' : null },
      json: () => Promise.resolve(body), text: () => Promise.resolve(''),
    } as unknown as Response
  }))
  return { listingUrls: () => urls.filter(u => u.includes('/api/v1/admin/accounts?')) }
}

async function setup() {
  vi.resetModules()
  const { initEncryption, encrypt } = await import('./encryption.js')
  initEncryption()
  const db = await import('./db/index.js')
  const instanceId = globalThis.crypto.randomUUID()
  db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(instanceId, 'https://example.social', 'cid', 'csec')
  const { tokenContext } = await import('./db/encryption-contexts.js')
  const tokenId = globalThis.crypto.randomUUID()
  db.default.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)')
    .run(tokenId, instanceId, encrypt('test-token', tokenContext(tokenId)), 'Bearer', 'read write admin:read admin:write')
  db.setScannerPreferredToken(instanceId, tokenId)
  const { runScan } = await import('./scanner.js')
  return { db, instanceId, runScan }
}

const scoredIds = (result: { preview: { account_id: string }[] }) => result.preview.map(e => e.account_id).sort()

describe('runScan dry-run scopes', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it('scores the whole approval queue for pending, past the max-age window', async () => {
    const { db, instanceId, runScan } = await setup()
    db.updateScannerConfig(instanceId, { max_account_age_days: 7 })
    const mastodon = stubMastodon([makeAccount('1')], [makeAccount('2', { approved: false, ageDays: 30 })])

    const result = await runScan(instanceId, true, { scope: 'pending' })

    expect(mastodon.listingUrls()).toEqual(expect.arrayContaining([expect.stringContaining('pending=true')]))
    expect(scoredIds(result)).toEqual(['2'])
  })

  it('scores only unconfirmed accounts for unconfirmed', async () => {
    const { instanceId, runScan } = await setup()
    stubMastodon([makeAccount('1'), makeAccount('2', { confirmed: false })])

    const result = await runScan(instanceId, true, { scope: 'unconfirmed' })

    expect(scoredIds(result)).toEqual(['2'])
    expect(result.checked).toBe(1)
  })

  it('scores only accounts the scanner has acted on for flagged', async () => {
    const { db, instanceId, runScan } = await setup()
    await db.recordScannerAction({ instanceId, accountId: '2', action: 'silenced', source: 'scanner', username: 'user2', score: 90, notify: false })
    stubMastodon([makeAccount('1'), makeAccount('2')])

    const result = await runScan(instanceId, true, { scope: 'flagged' })

    expect(scoredIds(result)).toEqual(['2'])
  })

  it('ignores the scope and filter on a real run', async () => {
    const { instanceId, runScan } = await setup()
    const mastodon = stubMastodon([makeAccount('1'), makeAccount('2', { confirmed: false })])

    const result = await runScan(instanceId, false, { scope: 'unconfirmed', filter: { match: { kind: 'username', value: 'user1' } } })

    expect(mastodon.listingUrls()).toEqual([expect.stringMatching(REAL_RUN_LISTING)])
    expect(result.checked).toBe(2)
  })

  it('passes a match to Mastodon and scores what it returns, past the max-age window', async () => {
    const { db, instanceId, runScan } = await setup()
    db.updateScannerConfig(instanceId, { max_account_age_days: 7 })
    const mastodon = stubMastodon([], [makeAccount('1', { ageDays: 30 })])

    const result = await runScan(instanceId, true, { filter: { match: { kind: 'ip', value: '93.184.1.0/24' } } })

    expect(mastodon.listingUrls()).toEqual(expect.arrayContaining([expect.stringContaining('ip=93.184.1.0%2F24')]))
    expect(scoredIds(result)).toEqual(['1'])
  })

  it('judges shared IPs against what a real run lists, not the IP-filtered listing', async () => {
    const { instanceId, runScan } = await setup()
    const sameIp = ['1', '2', '3'].map((id) => makeAccount(id, { ip: '10.9.9.9', ageDays: 30 }))
    stubMastodon([makeAccount('4')], sameIp)

    const result = await runScan(instanceId, true, { filter: { match: { kind: 'ip', value: '10.9.9.9' } } })

    expect(scoredIds(result)).toEqual(['1', '2', '3'])
    for (const entry of result.preview) {
      expect(entry.reasons.join('\n')).not.toMatch(/IP shared with/)
    }
  })

  it('still counts IPs shared with accounts a real run would list', async () => {
    const { instanceId, runScan } = await setup()
    stubMastodon([makeAccount('4', { ip: '10.9.9.9' })], [makeAccount('1', { ip: '10.9.9.9', ageDays: 30 })])

    const result = await runScan(instanceId, true, { filter: { match: { kind: 'ip', value: '10.9.9.9' } } })

    expect(result.preview[0].reasons.join('\n')).toMatch(/IP shared with another account/)
  })

  it('drops accounts outside the date range that the id bounds let through', async () => {
    const { instanceId, runScan } = await setup()
    // A pre-2021 account has a small sequential id, so max_id alone can't exclude it.
    stubMastodon([], [makeAccount('1', { ageDays: 2 }), makeAccount('2', { ageDays: 400 })])

    const result = await runScan(instanceId, true, { filter: { toDay: dayAgo(300) } })

    expect(scoredIds(result)).toEqual(['2'])
  })

  it('combines a start date with a narrower scope, checking created_at rather than ids', async () => {
    const { instanceId, runScan } = await setup()
    // Only a start date: the listing is the real-run one, fetched once and reused.
    const mastodon = stubMastodon([makeAccount('1'), makeAccount('2', { confirmed: false }), makeAccount('3', { confirmed: false, ageDays: 30 })])

    const result = await runScan(instanceId, true, { scope: 'unconfirmed', filter: { fromDay: dayAgo(5) } })

    // A since_id would drop accounts whose ids predate Mastodon's timestamp ids.
    expect(mastodon.listingUrls()).toEqual([expect.stringMatching(REAL_RUN_LISTING)])
    expect(scoredIds(result)).toEqual(['2'])
  })

  it('skips the real-run listing when the narrowed listing has nothing to score', async () => {
    const { instanceId, runScan } = await setup()
    const mastodon = stubMastodon([makeAccount('1')], [])

    const result = await runScan(instanceId, true, { scope: 'pending' })

    expect(mastodon.listingUrls()).toEqual([expect.stringContaining('pending=true')])
    expect(result.checked).toBe(0)
  })
})

describe('runScan recent runs', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it('records a real run with its trigger, and not a dry run', async () => {
    const { instanceId, runScan } = await setup()
    const { getState } = await import('./scanner-state.js')
    stubMastodon([makeAccount('1'), makeAccount('2')])

    await runScan(instanceId, true)
    expect(getState(instanceId).recentRuns).toHaveLength(0)

    await runScan(instanceId, false, { trigger: 'interval' })
    expect(getState(instanceId).recentRuns).toEqual([
      expect.objectContaining({ kind: 'recent', trigger: 'interval', ok: true, checked: 2, error: null }),
    ])
  })

  it('records a timed-out run as failed and dates the error separately from the last success', async () => {
    const { instanceId, runScan } = await setup()
    const { getState } = await import('./scanner-state.js')
    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }) }))

    const result = await runScan(instanceId, false, { trigger: 'interval' })

    expect(result.error).toMatch(/timed out/)
    const state = getState(instanceId)
    expect(state.recentRuns).toEqual([expect.objectContaining({ ok: false, error: result.error })])
    expect(state.lastRunErrorAt).toBeInstanceOf(Date)
    expect(state.lastRunAt).toBeNull()
  })

  it('does not record runs skipped during a rate-limit window', async () => {
    const { instanceId, runScan } = await setup()
    const { getState } = await import('./scanner-state.js')
    getState(instanceId).rateLimitedUntil = new Date(Date.now() + 3600_000)

    const result = await runScan(instanceId, false, { trigger: 'interval' })

    expect(result.error).toBeTruthy()
    expect(getState(instanceId).recentRuns).toHaveLength(0)
  })
})
