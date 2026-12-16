import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')
// instanceFetch (ssrf.ts) uses undici's hardenedFetch which bypasses vi.stubGlobal('fetch').
// Setting ALLOW_TEST_INSTANCE makes instanceFetch fall back to globalThis.fetch for the
// test URL, so our vi.stubGlobal stub intercepts those calls.
process.env.ALLOW_TEST_INSTANCE = 'https://example.social'

// Mock the entire DNS/RDAP module so no real network calls happen during scoring.
// fetchPublicResource uses undici's hardenedFetch which bypasses vi.stubGlobal('fetch').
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
// so unrelated network paths (RDAP, etc.) don't throw in the ordering test.
// `remaining` sets the x-ratelimit-remaining header the scanner reads for its
// budget check (default 300 = plenty).
function mockFetch(routes: Array<{ match: string; status: number; body?: unknown; text?: string }>, remaining = '300') {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    const hit = routes.find(r => url.includes(r.match))
    const { status, body, text } = hit ?? { status: 200, body: {}, text: undefined }
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: {
        get: (h: string) =>
          h === 'x-ratelimit-remaining' ? remaining
          : h === 'x-ratelimit-limit' ? '300'
          : h === 'x-ratelimit-reset' ? new Date(Date.now() + 300_000).toISOString()
          : null,
      },
      json: () => Promise.resolve(body ?? {}),
      text: () => Promise.resolve(text ?? ''),
    } as unknown as Response
  })
}

// One local account with enough fields to pass through scoreAccount
const oneAccount = {
  id: '12345',
  username: 'newuser',
  domain: null,
  email: 'newuser@example.social',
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
    display_name: 'New User',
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
  rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)').run(tokenId, instanceId, encrypt('test-token', tokenContext(tokenId)), 'Bearer', 'read write admin:read')
  db.setScannerPreferredToken(instanceId, tokenId)

  const { runScan } = await import('./scanner.js')
  return { db, instanceId, runScan }
}

describe('a scan against an unavailable instance', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it.each([502, 503, 504])('reports a %s as an outage to retry, logged as a warning not a scan error', async (status) => {
    const { instanceId, runScan } = await setup()
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts', status },
    ]))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const result = await runScan(instanceId)
      expect(result).toMatchObject({ error: expect.stringContaining('(instance unavailable). Will retry on next run.') })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[scanner:${instanceId}]`))
      expect(error).not.toHaveBeenCalledWith(expect.stringContaining('Scan error'), expect.anything())
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })
})

describe('scan results commit', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it('writes account_scan_results on a real run', async () => {
    const { db, instanceId, runScan } = await setup()

    vi.stubGlobal('fetch', mockFetch([
      { match: 'admin/accounts?limit=1', status: 200, body: [] },
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts', status: 200, body: [oneAccount] },
    ]))

    await runScan(instanceId)

    const results = await db.getAccountScanResults(instanceId)
    expect(results).toHaveLength(1)
    expect(results[0].account_id).toBe('12345')
  })

  it('does not write account_scan_results on a dry run', async () => {
    const { db, instanceId, runScan } = await setup()

    vi.stubGlobal('fetch', mockFetch([
      { match: 'admin/accounts?limit=1', status: 200, body: [] },
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts', status: 200, body: [oneAccount] },
    ]))

    await runScan(instanceId, true) // dryRun=true

    expect(await db.getAccountScanResults(instanceId)).toHaveLength(0)
  })

  it('persists a deferral warning without clobbering the last run summary', async () => {
    const { db, instanceId, runScan } = await setup()

    const routes = [
      { match: 'admin/accounts?limit=1', status: 200, body: [] },
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts', status: 200, body: [oneAccount] },
    ]

    // First a healthy run so there's a real last-run summary to protect.
    vi.stubGlobal('fetch', mockFetch(routes, '300'))
    await runScan(instanceId)
    const afterRun = db.getOrCreateScannerConfig(instanceId)
    expect(afterRun.last_run_checked).toBe(1)
    expect(afterRun.last_run_warnings).toBeNull()

    // Then a cycle where remaining=50 is below the budget needed to scan the one
    // account (actionBudget + INTERACTIVE_RESERVE), so it defers before scoring.
    vi.stubGlobal('fetch', mockFetch(routes, '50'))
    await runScan(instanceId)

    const afterDefer = db.getOrCreateScannerConfig(instanceId)
    // The deferral is surfaced for the banner...
    expect(afterDefer.last_run_warnings).toEqual([expect.stringContaining('deferred')])
    // ...but the previous real run's summary stats are left intact, not zeroed.
    expect(afterDefer.last_run_checked).toBe(1)
  })

  it('warns but does not disable on a single scope error, then disables on a confirming second run', async () => {
    const { db, instanceId, runScan } = await setup()
    db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true, enabled: true })

    vi.stubGlobal('fetch', mockFetch([
      { match: '/action', status: 403, body: {}, text: 'outside the authorized scopes' },
      { match: 'admin/accounts?limit=1', status: 200, body: [] },
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts', status: 200, body: [oneAccount] },
    ]))

    const { getState } = await import('./scanner-state.js')

    const first = await runScan(instanceId)
    expect(first.actioned).toBe(0)
    expect(first.warnings?.join(' ')).toMatch(/admin:write/)
    // One occurrence just warns and starts a streak; scanner stays running.
    expect(first.warnings?.join(' ')).toMatch(/if this happens again/i)
    expect(db.getOrCreateScannerConfig(instanceId).enabled).toBe(true)
    expect(getState(instanceId).lastRunError).toBeNull()

    const second = await runScan(instanceId)
    expect(second.warnings?.join(' ')).toMatch(/admin:write/)
    expect(second.warnings?.join(' ')).toMatch(/has been turned off/)
    expect(db.getOrCreateScannerConfig(instanceId).enabled).toBe(false)
    expect(getState(instanceId).lastRunError).toMatch(/admin:write/)
  })
  it('retracts a cleared account the hook holds, even after a moderator logged other actions', async () => {
    const { db, instanceId, runScan } = await setup()
    const recordReversed = vi.fn().mockResolvedValue(undefined)
    const { setScannerScoringHook } = await import('./scanner-hooks.js')
    setScannerScoringHook({
      scoreBatch: async () => new Map(), recordActioned: async () => {}, recordReversed,
      heldAccountIds: async ({ among }) => among,
    })
    await db.recordScannerAction({
      instanceId, accountId: oneAccount.id, action: 'silenced', source: 'scanner', username: oneAccount.username, score: 95, notify: false,
    })
    for (const action of ['suspended', 'unsuspended'] as const) {
      await db.recordScannerAction({ instanceId, accountId: oneAccount.id, action, source: 'admin', username: oneAccount.username, score: null, notify: false })
    }
    vi.stubGlobal('fetch', mockFetch([
      { match: 'admin/accounts?limit=1', status: 200, body: [] },
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts', status: 200, body: [{ ...oneAccount, silenced: false, suspended: false, disabled: false }] },
    ]))

    await runScan(instanceId)
    expect(recordReversed).toHaveBeenCalledWith(expect.objectContaining({ accountIds: [oneAccount.id] }))
    setScannerScoringHook(null)
  })

  it('handles an unfrozen account once: one log entry, one reversal notice, however many scans follow', async () => {
    const { db, instanceId, runScan } = await setup()
    // Like the real hook: holds the account until it is retracted.
    const held = new Set([oneAccount.id])
    const recordReversed = vi.fn(async ({ accountIds }: { accountIds: string[] }) => { accountIds.forEach(id => held.delete(id)) })
    const { setScannerScoringHook } = await import('./scanner-hooks.js')
    setScannerScoringHook({
      scoreBatch: async () => new Map(), recordActioned: async () => {}, recordReversed,
      heldAccountIds: async ({ among }) => among.filter(id => held.has(id)),
    })

    // The scanner froze this account earlier; an admin has since unfrozen it in Mastodon.
    await db.recordScannerAction({
      instanceId, accountId: oneAccount.id, action: 'frozen', source: 'scanner', username: oneAccount.username, score: 95, notify: false,
    })
    vi.stubGlobal('fetch', mockFetch([
      { match: 'admin/accounts?limit=1', status: 200, body: [] },
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts', status: 200, body: [{ ...oneAccount, disabled: false }] },
    ]))

    await runScan(instanceId)
    await runScan(instanceId)
    await runScan(instanceId)

    const logged = db.default.prepare('SELECT action FROM scanner_actions WHERE instance_id = ? ORDER BY id').all(instanceId)
    expect(logged).toEqual([{ action: 'frozen' }, { action: 'unfrozen' }])
    expect(recordReversed).toHaveBeenCalledTimes(1)
    expect(recordReversed.mock.calls[0][0].accountIds).toEqual([oneAccount.id])
    setScannerScoringHook(null)
  })

  it.each(['suspended', 'frozen', 'silenced'] as const)('does not read its own %s action as an admin reversal', async (action) => {
    const { db, instanceId, runScan } = await setup()
    db.updateScannerConfig(instanceId, {
      enabled: true,
      suspend_enabled: action === 'suspended', suspend_threshold: 0,
      freeze_enabled: action === 'frozen', freeze_threshold: 0,
      silence_enabled: action === 'silenced', silence_threshold: 0,
    })
    // Like the real hook: holds what it was handed as actioned until it is retracted.
    const held = new Set<string>()
    const recordReversed = vi.fn(async ({ accountIds }: { accountIds: string[] }) => { accountIds.forEach(id => held.delete(id)) })
    const { setScannerScoringHook } = await import('./scanner-hooks.js')
    setScannerScoringHook({
      scoreBatch: async () => new Map(), recordReversed,
      recordActioned: async ({ accounts }) => { accounts.forEach(a => held.add(a.id)) },
      heldAccountIds: async ({ among }) => among.filter(id => held.has(id)),
    })
    vi.stubGlobal('fetch', mockFetch([
      { match: 'admin/accounts?limit=1', status: 200, body: [] },
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts', status: 200, body: [oneAccount] },
    ]))

    expect((await runScan(instanceId)).actioned).toBe(1)

    const logged = db.default.prepare('SELECT action, source FROM scanner_actions WHERE instance_id = ? ORDER BY id').all(instanceId)
    expect(logged).toEqual([{ action, source: 'scanner' }])
    expect(held.has(oneAccount.id)).toBe(true)
    expect(recordReversed).not.toHaveBeenCalled()
    setScannerScoringHook(null)
  })

  describe('auto-approve', () => {
    const pending = { ...oneAccount, approved: false }
    async function approveScan(
      account: typeof pending, scoreBatch = async () => new Map(),
      before?: (db: Awaited<ReturnType<typeof setup>>['db'], instanceId: string) => Promise<void>,
    ) {
      const { db, instanceId, runScan } = await setup()
      db.updateScannerConfig(instanceId, { enabled: true, approve_enabled: true, approve_threshold: 99 })
      await before?.(db, instanceId)
      const recordActioned = vi.fn(async () => {})
      const { setScannerScoringHook } = await import('./scanner-hooks.js')
      setScannerScoringHook({ scoreBatch, recordActioned })
      const fetchMock = mockFetch([
        { match: 'admin/accounts?limit=1', status: 200, body: [] },
        { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
        { match: `/accounts/${account.id}`, status: 200, body: { ...account, approved: true } },
        { match: '/api/v1/admin/accounts', status: 200, body: [account] },
      ])
      vi.stubGlobal('fetch', fetchMock)
      const result = await runScan(instanceId)
      setScannerScoringHook(null)
      const approveCalls = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/approve'))
      const stored = db.default.prepare('SELECT acc_approved, predicted_action FROM account_scan_results WHERE instance_id = ?').get(instanceId)
      return { result, recordActioned, approveCalls, stored }
    }

    it('approves a clean pending account without adding it to the known-bad pool, and stores it as approved', async () => {
      const { approveCalls, recordActioned, stored } = await approveScan(pending)
      expect(approveCalls).toHaveLength(1)
      expect(recordActioned).not.toHaveBeenCalled()
      expect(stored).toEqual({ acc_approved: 1, predicted_action: 'approved' })
    })

    it('holds back when the shared-signals lookup failed', async () => {
      const { failedScoreBatch } = await import('./scanner-hooks.js')
      const { approveCalls } = await approveScan(pending, async () => failedScoreBatch([pending]))
      expect(approveCalls).toHaveLength(0)
    })

    it('holds back for an account a moderator limited while it was pending', async () => {
      const { approveCalls } = await approveScan({ ...pending, silenced: true })
      expect(approveCalls).toHaveLength(0)
    })

    it('holds back for a frozen confirmed pending account, even on its first scan, since approving unfreezes it', async () => {
      const { approveCalls } = await approveScan({ ...pending, disabled: true })
      expect(approveCalls).toHaveLength(0)
    })

    it('approves an unconfirmed account Mastodon disabled at sign-up (postponed confirmation emails)', async () => {
      const { approveCalls } = await approveScan({ ...pending, disabled: true, confirmed: false })
      expect(approveCalls).toHaveLength(1)
    })

    it('still approves an account whose earlier freeze a moderator reversed', async () => {
      const { approveCalls } = await approveScan(pending, undefined, async (db, instanceId) => {
        await db.recordScannerAction({ instanceId, accountId: pending.id, action: 'frozen', source: 'scanner', username: pending.username, score: 80, notify: false })
      })
      expect(approveCalls).toHaveLength(1)
    })
  })

  describe('pending accounts', () => {
    const pending = { ...oneAccount, approved: false }
    const logged = (db: Awaited<ReturnType<typeof setup>>['db'], instanceId: string) =>
      db.default.prepare('SELECT action, source FROM scanner_actions WHERE instance_id = ? ORDER BY id').all(instanceId)
    const stored = (db: Awaited<ReturnType<typeof setup>>['db'], instanceId: string) =>
      db.default.prepare('SELECT predicted_action, did_action, acc_approved FROM account_scan_results WHERE instance_id = ?').get(instanceId)

    it("doesn't log a pending account Mastodon disabled at sign-up as a moderator freeze", async () => {
      const { db, instanceId, runScan } = await setup()
      db.updateScannerConfig(instanceId, { enabled: true })
      vi.stubGlobal('fetch', mockFetch([
        { match: 'admin/accounts?limit=1', status: 200, body: [] },
        { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
        { match: '/api/v1/admin/accounts', status: 200, body: [{ ...pending, disabled: true, confirmed: false }] },
      ]))
      await runScan(instanceId)
      expect(logged(db, instanceId)).toEqual([])
      expect(stored(db, instanceId)).toMatchObject({ predicted_action: 'none' })
    })

    it('does log one that turned disabled since the last scan', async () => {
      const { db, instanceId, runScan } = await setup()
      db.updateScannerConfig(instanceId, { enabled: true })
      const scanWith = async (account: typeof pending) => {
        vi.stubGlobal('fetch', mockFetch([
          { match: 'admin/accounts?limit=1', status: 200, body: [] },
          { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
          { match: '/api/v1/admin/accounts', status: 200, body: [account] },
        ]))
        await runScan(instanceId)
      }
      // Unconfirmed, so only seeing it turn disabled marks it a freeze.
      await scanWith({ ...pending, confirmed: false })
      await scanWith({ ...pending, disabled: true, confirmed: false })
      expect(logged(db, instanceId)).toEqual([{ action: 'frozen', source: 'admin' }])
    })

    it('counts a reject in the run summary and the stats', async () => {
      const { db, instanceId, runScan } = await setup()
      db.updateScannerConfig(instanceId, { enabled: true, reject_enabled: true, reject_threshold: 1 })
      vi.stubGlobal('fetch', mockFetch([
        { match: 'admin/accounts?limit=1', status: 200, body: [] },
        { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
        { match: '/reject', status: 200, body: {} },
        { match: '/api/v1/admin/accounts', status: 200, body: [pending] },
      ]))
      expect((await runScan(instanceId)).actioned).toBe(1)
      expect(db.getScannerStats(instanceId).total).toMatchObject({ actioned: 1, rejected: 1, silenced: 0 })
      expect(logged(db, instanceId)).toEqual([{ action: 'rejected', source: 'scanner' }])
    })

    it('counts and logs nothing when Mastodon refuses a reject', async () => {
      const { db, instanceId, runScan } = await setup()
      db.updateScannerConfig(instanceId, { enabled: true, reject_enabled: true, reject_threshold: 1 })
      const fetchMock = mockFetch([
        { match: 'admin/accounts?limit=1', status: 200, body: [] },
        { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
        { match: '/reject', status: 403, body: { error: 'This action is not allowed' }, text: '{"error":"This action is not allowed"}' },
        { match: '/api/v1/admin/accounts', status: 200, body: [pending] },
      ])
      vi.stubGlobal('fetch', fetchMock)
      expect((await runScan(instanceId)).actioned).toBe(0)
      expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/reject'))).toBe(true)
      expect(stored(db, instanceId)).toMatchObject({ did_action: 0 })
      expect(logged(db, instanceId)).toEqual([])
    })
  })

  it('does not read its own escalation of a held account as an admin reversal', async () => {
    const { db, instanceId, runScan } = await setup()
    db.updateScannerConfig(instanceId, {
      enabled: true, suspend_enabled: true, suspend_threshold: 0,
      freeze_enabled: false, silence_enabled: false,
    })
    const held = new Set([oneAccount.id])
    const recordReversed = vi.fn(async ({ accountIds }: { accountIds: string[] }) => { accountIds.forEach(id => held.delete(id)) })
    const { setScannerScoringHook } = await import('./scanner-hooks.js')
    setScannerScoringHook({
      scoreBatch: async () => new Map(), recordReversed, recordActioned: async () => {},
      heldAccountIds: async ({ among }) => among.filter(id => held.has(id)),
    })
    await db.recordScannerAction({
      instanceId, accountId: oneAccount.id, action: 'silenced', source: 'scanner', username: oneAccount.username, score: 80, notify: false,
    })
    vi.stubGlobal('fetch', mockFetch([
      { match: 'admin/accounts?limit=1', status: 200, body: [] },
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts', status: 200, body: [{ ...oneAccount, silenced: true }] },
    ]))

    expect((await runScan(instanceId)).actioned).toBe(1)

    const logged = db.default.prepare('SELECT action, source FROM scanner_actions WHERE instance_id = ? ORDER BY id').all(instanceId)
    expect(logged).toEqual([{ action: 'silenced', source: 'scanner' }, { action: 'suspended', source: 'scanner' }])
    expect(recordReversed).not.toHaveBeenCalled()
    setScannerScoringHook(null)
  })
})
