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

const account = {
  id: '12345',
  username: 'newuser',
  domain: null,
  email: 'newuser@example.social',
  created_at: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
  ip: '93.184.216.34',
  ips: [{ ip: '93.184.216.34', used_at: new Date().toISOString() }],
  confirmed: true, suspended: false, silenced: false, disabled: false, approved: true,
  invite_request: null, invited_by_account: null,
  account: {
    display_name: 'New User', note: '', avatar: 'https://example.social/avatar.jpg', header: 'https://example.social/header.jpg',
    bot: false, fields: [], followers_count: 0, following_count: 0, statuses_count: 0,
    created_at: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(), last_status_at: null,
  },
}

// Mastodon listing `listed`; records every URL asked for. `onListing` runs as the listing is served.
function stubMastodon(listed: object[], onListing?: () => Promise<void>) {
  const urls: string[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    urls.push(url)
    const isListing = url.includes('/api/v1/admin/accounts') && !url.includes('/action') && !url.includes('admin/accounts?limit=1')
    if (isListing && onListing) await onListing()
    const body = url.includes('admin/accounts?limit=1') ? []
      : url.includes('/api/v1/instance') ? { languages: ['en'] }
      : url.includes('/api/v1/admin/accounts') && !url.includes('/action') ? listed
      : {}
    return {
      status: 200, ok: true,
      headers: { get: (h: string) => h === 'x-ratelimit-remaining' ? '300' : h === 'x-ratelimit-limit' ? '300' : null },
      json: () => Promise.resolve(body), text: () => Promise.resolve(''),
    } as unknown as Response
  })
  vi.stubGlobal('fetch', fetchMock)
  return { urls, fetchMock, actionCalls: () => urls.filter(u => u.includes('/action')) }
}

async function setup({ withToken = true } = {}) {
  vi.resetModules()
  const { initEncryption, encrypt } = await import('./encryption.js')
  initEncryption()
  const db = await import('./db/index.js')
  const rawDb = db.default
  const instanceId = globalThis.crypto.randomUUID()
  rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(instanceId, 'https://example.social', 'cid', 'csec')
  if (withToken) {
    const { tokenContext } = await import('./db/encryption-contexts.js')
    const tokenId = globalThis.crypto.randomUUID()
    rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)')
      .run(tokenId, instanceId, encrypt('test-token', tokenContext(tokenId)), 'Bearer', 'read write admin:read admin:write')
    db.setScannerPreferredToken(instanceId, tokenId)
  }
  const { runScan } = await import('./scanner.js')
  const { getState } = await import('./scanner-state.js')
  return { db, rawDb, instanceId, runScan, getState }
}

describe('runScan — accounts a moderator has already handled', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it('does not re-silence an account an admin un-silenced, however high it scores', async () => {
    const { db, instanceId, runScan } = await setup()
    // Any score is enough to silence.
    db.updateScannerConfig(instanceId, { silence_enabled: true, silence_threshold: 0 })
    await db.recordScannerAction({ instanceId, accountId: account.id, action: 'silenced', source: 'scanner', username: account.username, score: 95, notify: false })
    const mastodon = stubMastodon([{ ...account, silenced: false }])

    const result = await runScan(instanceId)

    expect(mastodon.actionCalls()).toEqual([])
    expect(result.actioned).toBe(0)
    const [scan] = await db.getAccountScanResults(instanceId)
    expect(scan.reasons).toEqual(expect.arrayContaining([expect.stringContaining('manually reinstated by an admin')]))
  })

  it('still silences a high-scoring account it has never acted on', async () => {
    const { db, instanceId, runScan } = await setup()
    db.updateScannerConfig(instanceId, { silence_enabled: true, silence_threshold: 0 })
    const mastodon = stubMastodon([account])

    const result = await runScan(instanceId)

    expect(mastodon.actionCalls()).toHaveLength(1)
    expect(result.actioned).toBe(1)
  })

  it('logs a silence a moderator applied in Mastodon once, as theirs, across scans', async () => {
    const { rawDb, instanceId, runScan } = await setup()
    const mastodon = stubMastodon([{ ...account, silenced: true }])

    await runScan(instanceId)
    await runScan(instanceId)

    expect(mastodon.actionCalls()).toEqual([])
    const logged = rawDb.prepare('SELECT action, source FROM scanner_actions WHERE instance_id = ? AND account_id = ?').all(instanceId, account.id)
    expect(logged).toEqual([{ action: 'silenced', source: 'admin' }])
  })

  it('logs a suspension a moderator applied in Mastodon once, and keeps the stored row as suspended', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    stubMastodon([account])
    await runScan(instanceId)
    const [before] = await db.getAccountScanResults(instanceId)

    const mastodon = stubMastodon([{ ...account, suspended: true }])
    await runScan(instanceId)
    await runScan(instanceId)

    expect(mastodon.actionCalls()).toEqual([])
    const logged = rawDb.prepare('SELECT action, source FROM scanner_actions WHERE instance_id = ? AND account_id = ?').all(instanceId, account.id)
    expect(logged).toEqual([{ action: 'suspended', source: 'admin' }])
    const [after] = await db.getAccountScanResults(instanceId)
    expect(after).toMatchObject({
      account_id: account.id, score: before.score, reasons: before.reasons,
      predicted_action: 'suspended', did_action: false,
    })
    expect(after.account_status.suspended).toBe(true)
  })

  it('logs a moderator\'s suspension of an account that signed up since the last scan, without a stored row', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    db.getOrCreateScannerConfig(instanceId)
    rawDb.prepare('UPDATE bot_scanner_config SET last_listed_at = ? WHERE instance_id = ?').run(Math.floor(Date.now() / 1000) - 3 * 24 * 3600, instanceId)
    stubMastodon([{ ...account, suspended: true }])

    await runScan(instanceId)

    const logged = rawDb.prepare('SELECT action, source FROM scanner_actions WHERE instance_id = ? AND account_id = ?').all(instanceId, account.id)
    expect(logged).toEqual([{ action: 'suspended', source: 'admin' }])
    expect(await db.getAccountScanResults(instanceId)).toEqual([])
  })

  it('falls back to last_run_at when no real run has stored last_listed_at yet', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    db.getOrCreateScannerConfig(instanceId)
    rawDb.prepare('UPDATE bot_scanner_config SET last_run_at = ?, last_listed_at = NULL WHERE instance_id = ?').run(Math.floor(Date.now() / 1000) - 3 * 24 * 3600, instanceId)
    stubMastodon([{ ...account, suspended: true }])

    await runScan(instanceId)

    const logged = rawDb.prepare('SELECT action, source FROM scanner_actions WHERE instance_id = ? AND account_id = ?').all(instanceId, account.id)
    expect(logged).toEqual([{ action: 'suspended', source: 'admin' }])
  })

  it('does not log a suspension already in place before tracking began', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    stubMastodon([{ ...account, suspended: true }])
    await runScan(instanceId)
    // A later scan still has no sign of when it happened: the account predates the last run.
    await runScan(instanceId)

    expect(rawDb.prepare('SELECT COUNT(*) AS c FROM scanner_actions WHERE instance_id = ?').get(instanceId)).toEqual({ c: 0 })
    expect(await db.getAccountScanResults(instanceId)).toEqual([])
  })

  it('logs a moderator lifting their suspension in Mastodon, so a later re-suspension is logged too', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    await db.recordScannerAction({ instanceId, accountId: account.id, action: 'suspended', source: 'admin', username: account.username, score: null, notify: false })

    stubMastodon([account])
    await runScan(instanceId)
    stubMastodon([{ ...account, suspended: true }])
    await runScan(instanceId)

    const logged = rawDb.prepare('SELECT action, source FROM scanner_actions WHERE instance_id = ? AND account_id = ? ORDER BY id').all(instanceId, account.id)
    expect(logged).toEqual([
      { action: 'suspended', source: 'admin' },
      { action: 'unsuspended', source: 'admin' },
      { action: 'suspended', source: 'admin' },
    ])
  })

  it('does not treat an older log row as proof that a suspension is new', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    await db.recordScannerAction({ instanceId, accountId: account.id, action: 'silenced', source: 'scanner', username: account.username, score: 60, notify: false })
    stubMastodon([{ ...account, silenced: true, suspended: true }])

    await runScan(instanceId)

    const logged = rawDb.prepare('SELECT action FROM scanner_actions WHERE instance_id = ? AND account_id = ? ORDER BY id').all(instanceId, account.id)
    expect(logged).toEqual([{ action: 'silenced' }])
  })

  it('logs one unsuspension when a moderator lifts their re-suspension of a scanner-suspended account', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    const log = (action: 'suspended' | 'unsuspended', source: 'scanner' | 'admin') =>
      db.recordScannerAction({ instanceId, accountId: account.id, action, source, username: account.username, score: null, notify: false })
    await log('suspended', 'scanner')
    await log('unsuspended', 'admin')
    await log('suspended', 'admin')
    stubMastodon([account])

    await runScan(instanceId)

    const logged = rawDb.prepare('SELECT action FROM scanner_actions WHERE instance_id = ? AND account_id = ? ORDER BY id').all(instanceId, account.id)
    expect(logged).toEqual([{ action: 'suspended' }, { action: 'unsuspended' }, { action: 'suspended' }, { action: 'unsuspended' }])
  })

  it('logs a lifted suspension even when the same scan logs the account\'s silence', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    await db.recordScannerAction({ instanceId, accountId: account.id, action: 'suspended', source: 'admin', username: account.username, score: null, notify: false })

    stubMastodon([{ ...account, silenced: true }])
    await runScan(instanceId)

    const logged = rawDb.prepare('SELECT action FROM scanner_actions WHERE instance_id = ? AND account_id = ? ORDER BY id').all(instanceId, account.id)
    expect(logged).toEqual([{ action: 'suspended' }, { action: 'unsuspended' }, { action: 'silenced' }])
  })

  it('keeps the scan time of a suspended account\'s carried-forward row', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    stubMastodon([account])
    await runScan(instanceId)
    rawDb.prepare('UPDATE account_scan_results SET scanned_at = 1000 WHERE instance_id = ?').run(instanceId)

    stubMastodon([{ ...account, suspended: true }])
    await runScan(instanceId)

    const [after] = await db.getAccountScanResults(instanceId)
    expect(after.scanned_at).toBe(1000)
  })

  it('leaves an account actioned after the listing was fetched for the next scan', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    stubMastodon([account])
    await runScan(instanceId)
    const [before] = await db.getAccountScanResults(instanceId)

    // The listing still shows a suspension a moderator lifts through Fediponics mid-scan.
    await db.recordScannerAction({ instanceId, accountId: account.id, action: 'suspended', source: 'admin', username: account.username, score: null, notify: false })
    stubMastodon([{ ...account, suspended: true }], () => db.recordScannerAction({
      instanceId, accountId: account.id, action: 'unsuspended', source: 'admin', username: account.username, score: null, notify: false,
    }))
    await runScan(instanceId)

    const logged = rawDb.prepare('SELECT action FROM scanner_actions WHERE instance_id = ? AND account_id = ? ORDER BY id').all(instanceId, account.id)
    expect(logged).toEqual([{ action: 'suspended' }, { action: 'unsuspended' }])
    const [after] = await db.getAccountScanResults(instanceId)
    expect(after.account_status).toEqual(before.account_status)
    expect(after.predicted_action).toBe(before.predicted_action)
  })

  it('does not log its own suspension again as a moderator\'s', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    await db.recordScannerAction({ instanceId, accountId: account.id, action: 'suspended', source: 'scanner', username: account.username, score: 95, notify: false })
    stubMastodon([{ ...account, suspended: true }])

    await runScan(instanceId)

    const logged = rawDb.prepare('SELECT action, source FROM scanner_actions WHERE instance_id = ? AND account_id = ?').all(instanceId, account.id)
    expect(logged).toEqual([{ action: 'suspended', source: 'scanner' }])
  })

  it('stores the listing time on a real run only, no later than the finish time', async () => {
    const { db, instanceId, runScan } = await setup()
    stubMastodon([account])
    await runScan(instanceId, true)
    expect(db.getOrCreateScannerConfig(instanceId).last_listed_at).toBeNull()

    await runScan(instanceId)
    const { last_listed_at, last_run_at } = db.getOrCreateScannerConfig(instanceId)
    expect(last_listed_at).toEqual(expect.any(Number))
    expect(last_listed_at!).toBeLessThanOrEqual(last_run_at!)
  })

  it('logs nothing for a moderator\'s suspension on a dry run', async () => {
    const { rawDb, instanceId, runScan } = await setup()
    stubMastodon([{ ...account, suspended: true }])

    await runScan(instanceId, true)

    expect(rawDb.prepare('SELECT COUNT(*) AS c FROM scanner_actions WHERE instance_id = ?').get(instanceId)).toEqual({ c: 0 })
  })

  it('logs nothing for a moderator\'s silence on a dry run', async () => {
    const { rawDb, instanceId, runScan } = await setup()
    stubMastodon([{ ...account, silenced: true }])

    await runScan(instanceId, true)

    expect(rawDb.prepare('SELECT COUNT(*) AS c FROM scanner_actions WHERE instance_id = ?').get(instanceId)).toEqual({ c: 0 })
  })
})

describe('runScan — when not to scan', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it('does nothing while the app administrator has turned scanning off', async () => {
    const { db, instanceId, runScan } = await setup()
    db.setAppSetting('bot_scanner_disabled', 'true')
    const mastodon = stubMastodon([account])

    const result = await runScan(instanceId)

    expect(result).toMatchObject({ checked: 0, actioned: 0 })
    expect(mastodon.urls).toEqual([])
  })

  it('skips a scan that starts while another is still running', async () => {
    const { instanceId, runScan } = await setup()
    const mastodon = stubMastodon([account])
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const real = mastodon.fetchMock.getMockImplementation()!
    mastodon.fetchMock.mockImplementationOnce(async (input) => { await gate; return real(input) })

    const first = runScan(instanceId)
    const second = await runScan(instanceId)
    release()
    await first

    expect(second).toMatchObject({ checked: 0, actioned: 0 })
    expect((await first).checked).toBe(1)
  })

  it('lets a dry run proceed alongside a real scan', async () => {
    const { instanceId, getState, runScan } = await setup()
    stubMastodon([account])
    getState(instanceId).isScanning = true

    const dry = await runScan(instanceId, true)

    expect(dry.checked).toBe(1)
    getState(instanceId).isScanning = false
  })

  it('waits out a rate-limit window, then clears it and scans', async () => {
    const { instanceId, getState, runScan } = await setup()
    const mastodon = stubMastodon([account])
    const state = getState(instanceId)

    state.rateLimitedUntil = new Date(Date.now() + 60_000)
    expect(await runScan(instanceId)).toMatchObject({ checked: 0, error: expect.stringMatching(/429/) })
    expect(mastodon.urls).toEqual([])

    state.rateLimitedUntil = new Date(Date.now() - 1)
    expect((await runScan(instanceId)).checked).toBe(1)
    expect(state.rateLimitedUntil).toBeNull()
  })

  it('reports an instance that no longer exists, without leaving it marked as scanning', async () => {
    const { runScan, getState } = await setup()
    const mastodon = stubMastodon([account])
    const missing = globalThis.crypto.randomUUID()

    const result = await runScan(missing)

    expect(result.error).toBe('Instance not found')
    expect(getState(missing)).toMatchObject({ lastRunError: 'Instance not found', isScanning: false })
    expect(mastodon.urls).toEqual([])
  })

  it('reports an instance with no token to scan with', async () => {
    const { instanceId, runScan } = await setup({ withToken: false })
    const mastodon = stubMastodon([account])

    const result = await runScan(instanceId)

    expect(result.error).toBe((await import('./scanner.js')).NO_SCANNER_ACCOUNT)
    expect(mastodon.urls).toEqual([])
  })

  it('says when its chosen account is signed out, rather than that it has none', async () => {
    const { db, rawDb, instanceId, runScan } = await setup()
    const tokenId = db.getScannerPreferredTokenId(instanceId)!
    rawDb.prepare("UPDATE tokens SET username = 'bot' WHERE id = ?").run(tokenId)
    db.signOutToken(tokenId)

    const result = await runScan(instanceId)

    expect(result.error).toBe("The bot scanner's account @bot is signed out. It resumes when they sign in to Fediponics again, or you choose another account.")
  })
})
