import { describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')
// Lets instanceFetch fall back to the stubbed global fetch for this URL.
process.env.ALLOW_TEST_INSTANCE = 'https://example.social'

vi.mock('./scanner-dns.js', () => ({
  checkDomainMx: vi.fn().mockResolvedValue({
    domain: 'example.social', hasMx: true, delegatesToDisposable: false,
    records: [], spf: 'strict', dmarc: 'reject', rdap: null,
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

// By default a /24 each, so the shared-subnet check stays out of tests that don't pass an IP.
function makeAccount(id: string, username: string, email: string, ip = `93.184.${id}.1`) {
  const createdAt = new Date(Date.now() - 2 * 3600 * 1000).toISOString()
  return {
    id, username, domain: null, email, created_at: createdAt,
    ip, ips: [{ ip, used_at: new Date().toISOString() }],
    confirmed: true, suspended: false, silenced: false, disabled: false, approved: true,
    invite_request: null, invited_by_account: null,
    account: {
      display_name: `Person ${username}`, note: '', avatar: '', header: '',
      bot: false, fields: [], followers_count: 0, following_count: 0, statuses_count: 0,
      created_at: createdAt, last_status_at: null,
    },
  }
}

function stubMastodon(listed: object[]) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    const body = url.includes('admin/accounts?limit=1') ? []
      : url.includes('/api/v1/instance') ? { languages: ['en'] }
      : url.includes('/api/v1/admin/accounts') && !url.includes('/action') ? listed
      : {}
    return {
      status: 200, ok: true,
      headers: { get: (h: string) => h === 'x-ratelimit-remaining' ? '300' : h === 'x-ratelimit-limit' ? '300' : null },
      json: () => Promise.resolve(body), text: () => Promise.resolve(''),
    } as unknown as Response
  }))
}

async function setup() {
  vi.resetModules()
  const { initEncryption, encrypt } = await import('./encryption.js')
  initEncryption()
  const db = await import('./db/index.js')
  const rawDb = db.default
  const instanceId = globalThis.crypto.randomUUID()
  rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(instanceId, 'https://example.social', 'cid', 'csec')
  const { tokenContext } = await import('./db/encryption-contexts.js')
  const tokenId = globalThis.crypto.randomUUID()
  rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)')
    .run(tokenId, instanceId, encrypt('test-token', tokenContext(tokenId)), 'Bearer', 'read write admin:read admin:write')
  db.setScannerPreferredToken(instanceId, tokenId)
  const { runScan } = await import('./scanner.js')
  return { instanceId, runScan }
}

describe('runScan — shared inbox and email domain across the batch', () => {
  it('scores Gmail variants of one inbox and a shared uncommon domain, on by default for a new instance', async () => {
    stubMastodon([
      makeAccount('1', 'maplefern', 'jsmith@gmail.com'),
      makeAccount('2', 'harborlights', 'j.smith+x@googlemail.com'),
      makeAccount('3', 'quietmoss', 'alice@catchall.example'),
      makeAccount('4', 'riverstone', 'bob@catchall.example'),
      makeAccount('5', 'cedarwing', 'carol@catchall.example'),
      makeAccount('6', 'fernhollow', 'erin@catchall.example'),
      makeAccount('7', 'loneowl', 'dave@gmail.com'),
    ])
    const { instanceId, runScan } = await setup()
    const result = await runScan(instanceId, true)
    const reasonsOf = (username: string) => result.preview.find((e) => e.username === username)!.reasons

    for (const u of ['maplefern', 'harborlights']) {
      expect(reasonsOf(u)).toContain('Email reaches the same inbox as another account in this scan batch (+20)')
    }
    for (const u of ['quietmoss', 'riverstone', 'cedarwing', 'fernhollow']) {
      expect(reasonsOf(u)).toContain('Uncommon email domain catchall.example used by 3 other inboxes in this scan batch (+10)')
    }
    expect(reasonsOf('loneowl').some((r) => r.includes('scan batch'))).toBe(false)
  })
})

describe('runScan — shared IP subnet across the batch', () => {
  it('scores a proxy pool rotating addresses in one /24, on by default for a new instance', async () => {
    stubMastodon([
      makeAccount('1', 'maplefern', 'a@gmail.com', '203.0.113.11'),
      makeAccount('2', 'harborlights', 'b@gmail.com', '203.0.113.12'),
      makeAccount('3', 'quietmoss', 'c@gmail.com', '203.0.113.13'),
      makeAccount('4', 'riverstone', 'd@gmail.com', '203.0.113.14'),
      makeAccount('5', 'loneowl', 'e@gmail.com', '198.51.100.7'),
    ])
    const { instanceId, runScan } = await setup()
    const result = await runScan(instanceId, true)
    const reasonsOf = (username: string) => result.preview.find((e) => e.username === username)!.reasons

    for (const u of ['maplefern', 'harborlights', 'quietmoss', 'riverstone']) {
      expect(reasonsOf(u)).toContain('IP subnet 203.0.113.0/24 used by 3 other accounts on a different IP in this scan batch (+10)')
    }
    expect(reasonsOf('loneowl').some((r) => r.includes('scan batch'))).toBe(false)
  })
})
