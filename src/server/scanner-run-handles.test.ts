import { beforeEach, describe, expect, it, vi } from 'vitest'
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
// so unrelated network paths don't throw.
function mockFetch(routes: Array<{ match: string; status: number; body?: unknown; text?: string }>) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    const hit = routes.find(r => url.includes(r.match))
    const { status, body, text } = hit ?? { status: 200, body: {}, text: undefined }
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: (h: string) => h === 'x-ratelimit-remaining' ? '300' : null },
      json: () => Promise.resolve(body ?? {}),
      text: () => Promise.resolve(text ?? ''),
    } as unknown as Response
  })
}

// following_count/statuses_count kept at 0 so scoreAccount doesn't attempt the
// optional statuses/first-follow lookups — keeps the mocked route list small.
function makeAccount(overrides: Partial<typeof BASE_ACCOUNT> = {}) {
  return { ...BASE_ACCOUNT, ...overrides, account: { ...BASE_ACCOUNT.account } }
}

const BASE_ACCOUNT = {
  id: '55001',
  username: 'newbie',
  domain: null as string | null,
  email: 'newbie@example.social',
  created_at: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
  ip: '93.184.216.34',
  ips: [{ ip: '93.184.216.34', used_at: new Date().toISOString() }],
  confirmed: true,
  suspended: false,
  silenced: false,
  disabled: false,
  approved: true,
  invite_request: null as string | null,
  invited_by_account: null as { id: string; username: string; domain: string | null; acct: string } | null,
  account: {
    display_name: 'Newbie',
    note: '',
    avatar: 'https://example.social/avatar.jpg',
    header: 'https://example.social/header.jpg',
    bot: false,
    fields: [] as { name: string; value: string; verified_at: string | null }[],
    followers_count: 0,
    following_count: 0,
    statuses_count: 0,
    created_at: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
    last_status_at: null as string | null,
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
  rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)').run(tokenId, instanceId, encrypt('test-token', tokenContext(tokenId)), 'Bearer', 'read write admin:read admin:write')
  db.setScannerPreferredToken(instanceId, tokenId)

  const { runScanByHandles } = await import('./scanner.js')
  const { getState } = await import('./scanner-state.js')
  return { db, instanceId, runScanByHandles, getState }
}

// Routes shared by every test: /instance for the language check, and the
// local username search runScanByHandles uses to resolve a handle to an account.
function routesFor(account: typeof BASE_ACCOUNT) {
  return [
    { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
    { match: `/api/v1/admin/accounts?username=${account.username}`, status: 200, body: [account] },
  ]
}

describe('runScanByHandles', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it('scores an account once when two handles differ only in case, so it never matches itself', async () => {
    const { instanceId, runScanByHandles } = await setup()
    const account = makeAccount({ email: 'jsmith@gmail.com' })
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts?username=', status: 200, body: [account] },
    ]))

    const result = await runScanByHandles(instanceId, ['Newbie', 'newbie'])

    expect(result.checked).toBe(1)
    expect(result.preview).toHaveLength(1)
    expect(result.preview[0].reasons.some((r) => r.includes('scan batch'))).toBe(false)
    expect(result.service_errors).toContain('@newbie: same account as @Newbie')
  })

  it('keeps the requested order when a handle repeats', async () => {
    const { instanceId, runScanByHandles } = await setup()
    const bob = makeAccount({ id: '1', username: 'bob' })
    const alice = makeAccount({ id: '2', username: 'alice' })
    vi.stubGlobal('fetch', mockFetch([
      { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
      { match: '/api/v1/admin/accounts?username=Bob', status: 200, body: [bob] },
      { match: '/api/v1/admin/accounts?username=bob', status: 200, body: [bob] },
      { match: '/api/v1/admin/accounts?username=alice', status: 200, body: [alice] },
    ]))

    const result = await runScanByHandles(instanceId, ['Bob', 'alice', 'bob'])

    expect(result.preview.map((e) => e.username)).toEqual(['bob', 'alice'])
  })

  describe('dry run (default)', () => {
    it('scores the account but takes no action and persists nothing', async () => {
      const { db, instanceId, runScanByHandles } = await setup()
      // silence_threshold: 0 means "any account crosses the line" — isolates
      // the test from exactly which scoring signals fire and by how much.
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true })
      const account = makeAccount()
      const fetchMock = mockFetch(routesFor(account))
      vi.stubGlobal('fetch', fetchMock)

      const result = await runScanByHandles(instanceId, [account.username])

      expect(result.dry_run).toBe(true)
      expect(result.checked).toBe(1)
      expect(result.preview[0].predicted_action).toBe('silenced')

      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/action'))).toBe(false)
      expect(await db.getAccountScanResult(instanceId, account.id)).toBeNull()
      expect(await db.getScannerActionsForAccount(instanceId, account.id)).toHaveLength(0)
      expect(db.getScannerStats(instanceId).total.actioned).toBe(0)
    })
  })

  describe('real run (dryRun = false)', () => {
    it('silences an account that scores above the threshold and persists the catch', async () => {
      const { db, instanceId, runScanByHandles } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true })
      const account = makeAccount()
      const fetchMock = mockFetch([
        ...routesFor(account),
        { match: `/api/v1/admin/accounts/${account.id}/action`, status: 200, body: {} },
      ])
      vi.stubGlobal('fetch', fetchMock)

      const result = await runScanByHandles(instanceId, [account.username], false)

      expect(result.dry_run).toBe(false)
      expect(result.checked).toBe(1)
      expect(result.actioned).toBe(1)

      const actionCall = fetchMock.mock.calls.find(([input]) => String(input).includes('/action'))
      expect(actionCall).toBeDefined()
      const [, init] = actionCall!
      expect(JSON.parse(init!.body as string)).toMatchObject({ type: 'silence' })

      const scanResult = await db.getAccountScanResult(instanceId, account.id)
      expect(scanResult?.did_action).toBe(true)
      expect(scanResult?.predicted_action).toBe('silenced')

      const actions = await db.getScannerActionsForAccount(instanceId, account.id)
      expect(actions).toHaveLength(1)
      expect(actions[0].action).toBe('silenced')
      expect(actions[0].source).toBe('scanner')

      const stats = db.getScannerStats(instanceId).total
      expect(stats.actioned).toBe(1)
      expect(stats.silenced).toBe(1)
    })

    it('counts a reject in the run summary and the stats', async () => {
      const { db, instanceId, runScanByHandles } = await setup()
      db.updateScannerConfig(instanceId, { reject_enabled: true, reject_threshold: 1 })
      const account = makeAccount({ approved: false })
      vi.stubGlobal('fetch', mockFetch([
        ...routesFor(account),
        { match: `/api/v1/admin/accounts/${account.id}/reject`, status: 200, body: {} },
      ]))

      const result = await runScanByHandles(instanceId, [account.username], false)

      expect(result.actioned).toBe(1)
      expect(db.getScannerStats(instanceId).total).toMatchObject({ actioned: 1, rejected: 1, silenced: 0 })
      expect((await db.getScannerActionsForAccount(instanceId, account.id))[0].action).toBe('rejected')
    })

    it('counts and logs nothing when Mastodon refuses a reject', async () => {
      const { db, instanceId, runScanByHandles } = await setup()
      db.updateScannerConfig(instanceId, { reject_enabled: true, reject_threshold: 1 })
      const account = makeAccount({ approved: false })
      const fetchMock = mockFetch([
        ...routesFor(account),
        { match: `/api/v1/admin/accounts/${account.id}/reject`, status: 403, text: '{"error":"This action is not allowed"}' },
      ])
      vi.stubGlobal('fetch', fetchMock)

      const result = await runScanByHandles(instanceId, [account.username], false)

      expect(result.actioned).toBe(0)
      expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/reject'))).toBe(true)
      expect(await db.getAccountScanResult(instanceId, account.id)).toMatchObject({ did_action: false })
      expect(await db.getScannerActionsForAccount(instanceId, account.id)).toHaveLength(0)
    })

    it('does not re-action an account an admin reinstated, as runScan does', async () => {
      const { db, instanceId, runScanByHandles } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true })
      const account = makeAccount()
      // The scanner silenced it before; Mastodon now shows it unsilenced.
      await db.recordScannerAction({ instanceId, accountId: account.id, action: 'silenced', source: 'scanner', username: account.username, score: 95, notify: false })
      const fetchMock = mockFetch(routesFor(account))
      vi.stubGlobal('fetch', fetchMock)

      const result = await runScanByHandles(instanceId, [account.username], false)

      expect(result.actioned).toBe(0)
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/action'))).toBe(false)
      expect(result.preview[0].reasons).toEqual(expect.arrayContaining([expect.stringContaining('manually reinstated by an admin')]))
      // The reinstatement is logged once, as runScan logs it.
      const actions = await db.getScannerActionsForAccount(instanceId, account.id)
      expect(actions.map((a: { action: string; source: string }) => [a.action, a.source])).toContainEqual(['unsilenced', 'admin'])
    })

    it('a dry run predicts no action for an account an admin reinstated', async () => {
      const { db, instanceId, runScanByHandles } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true })
      const account = makeAccount()
      await db.recordScannerAction({ instanceId, accountId: account.id, action: 'silenced', source: 'scanner', username: account.username, score: 95, notify: false })
      vi.stubGlobal('fetch', mockFetch(routesFor(account)))

      const result = await runScanByHandles(instanceId, [account.username])

      expect(result.actioned).toBe(0)
      expect(result.preview[0].predicted_action).toBe('none')
      expect(result.preview[0].reasons).toEqual(expect.arrayContaining([expect.stringContaining('manually reinstated by an admin')]))
      // Dry runs record nothing.
      expect(await db.getScannerActionsForAccount(instanceId, account.id)).toHaveLength(1)
    })

    it('stops on a 429 from a handle lookup and pauses the scheduled scanner', async () => {
      const { instanceId, runScanByHandles, getState } = await setup()
      const account = makeAccount()
      const fetchMock = mockFetch([
        { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
        { match: '/api/v1/admin/accounts?username=', status: 429, body: {} },
      ])
      vi.stubGlobal('fetch', fetchMock)

      const result = await runScanByHandles(instanceId, [account.username], false)

      expect(result.error).toMatch(/429/)
      expect(result.checked).toBe(0)
      expect(getState(instanceId).rateLimitedUntil).not.toBeNull()
      expect(getState(instanceId).recentRuns).toEqual([expect.objectContaining({ kind: 'handles', ok: false, error: result.error })])
      // A hard failure raises the scanner alert too, with its own time.
      expect(getState(instanceId).lastRunError).toBe(result.error)
      expect(getState(instanceId).lastRunErrorAt).toBeInstanceOf(Date)
    })

    it('lists a handle that was not found as failed without raising the scanner alert', async () => {
      const { instanceId, runScanByHandles, getState } = await setup()
      vi.stubGlobal('fetch', mockFetch([
        { match: '/api/v1/instance', status: 200, body: { languages: ['en'] } },
        { match: '/api/v1/admin/accounts?username=', status: 200, body: [] },
      ]))

      await runScanByHandles(instanceId, ['ghost'], false)

      expect(getState(instanceId).recentRuns).toEqual([expect.objectContaining({ ok: false, error: '@ghost: Not found' })])
      expect(getState(instanceId).lastRunError).toBeNull()
    })

    it('records nothing while scanning is switched off globally', async () => {
      const { instanceId, runScanByHandles, getState } = await setup()
      const { setAppSetting } = await import('./db/app-settings.js')
      setAppSetting('bot_scanner_disabled', 'true')
      const account = makeAccount()
      vi.stubGlobal('fetch', mockFetch(routesFor(account)))

      await runScanByHandles(instanceId, [account.username], false, { trigger: 'webhook' })

      expect(getState(instanceId).recentRuns).toHaveLength(0)
      expect(getState(instanceId).lastRunError).toBeNull()
    })

    it('records real runs in recent runs with their trigger, but not dry runs', async () => {
      const { instanceId, runScanByHandles, getState } = await setup()
      const account = makeAccount()
      vi.stubGlobal('fetch', mockFetch(routesFor(account)))

      await runScanByHandles(instanceId, [account.username], true)
      expect(getState(instanceId).recentRuns).toHaveLength(0)

      await runScanByHandles(instanceId, [account.username], false, { trigger: 'webhook' })
      expect(getState(instanceId).recentRuns).toEqual([
        expect.objectContaining({ kind: 'handles', trigger: 'webhook', ok: true, checked: 1, error: null }),
      ])
    })

    it('stops on a 429 from the instance lookup instead of carrying on', async () => {
      const { instanceId, runScanByHandles } = await setup()
      const account = makeAccount()
      const fetchMock = mockFetch([
        { match: '/api/v1/instance', status: 429, body: {} },
        { match: `/api/v1/admin/accounts?username=${account.username}`, status: 200, body: [account] },
      ])
      vi.stubGlobal('fetch', fetchMock)

      const result = await runScanByHandles(instanceId, [account.username], false)

      expect(result.error).toMatch(/429/)
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/admin/accounts'))).toBe(false)
    })

    it('does not action or persist an action when the account scores below every threshold', async () => {
      const { db, instanceId, runScanByHandles } = await setup()
      db.updateScannerConfig(instanceId, {
        silence_threshold: 1000, freeze_threshold: 1000, suspend_threshold: 1000, suspend_enabled: true,
      })
      const account = makeAccount()
      const fetchMock = mockFetch(routesFor(account))
      vi.stubGlobal('fetch', fetchMock)

      const result = await runScanByHandles(instanceId, [account.username], false)

      expect(result.actioned).toBe(0)
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/action'))).toBe(false)

      const scanResult = await db.getAccountScanResult(instanceId, account.id)
      expect(scanResult?.did_action).toBe(false)
      expect(scanResult?.predicted_action).toBe('none')
      expect(await db.getScannerActionsForAccount(instanceId, account.id)).toHaveLength(0)
    })

    it('keeps the decided action visible even when applying it fails (scope error)', async () => {
      const { db, instanceId, runScanByHandles, getState } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true, enabled: true })
      const account = makeAccount()
      const fetchMock = mockFetch([
        ...routesFor(account),
        { match: `/api/v1/admin/accounts/${account.id}/action`, status: 403, body: {}, text: 'outside the authorized scopes' },
      ])
      vi.stubGlobal('fetch', fetchMock)

      const result = await runScanByHandles(instanceId, [account.username], false)

      expect(result.actioned).toBe(0)
      expect(result.warnings?.join(' ')).toMatch(/admin:write/)

      // The action wasn't actually applied, but the account did score high
      // enough to warrant it — that intent must stay visible to the admin
      // rather than silently reading as a clean account.
      const scanResult = await db.getAccountScanResult(instanceId, account.id)
      expect(scanResult?.did_action).toBe(false)
      expect(scanResult?.predicted_action).toBe('silenced')
      expect(await db.getScannerActionsForAccount(instanceId, account.id)).toHaveLength(0)

      // A single occurrence just warns and starts a streak — see below for
      // the confirming second run that actually disables.
      expect(result.warnings?.join(' ')).toMatch(/if this happens again/i)
      expect(db.getOrCreateScannerConfig(instanceId).enabled).toBe(true)
      expect(getState(instanceId).lastRunError).toBeNull()
    })

    it('disables the scanner and surfaces a hard error once the scope error repeats on a second consecutive run', async () => {
      const { db, instanceId, runScanByHandles, getState } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true, enabled: true })
      const account = makeAccount()
      const fetchMock = mockFetch([
        ...routesFor(account),
        { match: `/api/v1/admin/accounts/${account.id}/action`, status: 403, body: {}, text: 'outside the authorized scopes' },
      ])
      vi.stubGlobal('fetch', fetchMock)

      const first = await runScanByHandles(instanceId, [account.username], false)
      expect(first.warnings?.join(' ')).toMatch(/if this happens again/i)
      expect(db.getOrCreateScannerConfig(instanceId).enabled).toBe(true)

      const second = await runScanByHandles(instanceId, [account.username], false)

      // Repeating on the very next run confirms it — now it disables.
      expect(second.warnings?.join(' ')).toMatch(/admin:write/)
      expect(second.warnings?.join(' ')).toMatch(/has been turned off/)
      expect(db.getOrCreateScannerConfig(instanceId).enabled).toBe(false)
      expect(getState(instanceId).lastRunError).toMatch(/admin:write/)
    })

    it('resets the scope-error streak after a clean run, so an isolated fluke never disables the scanner', async () => {
      const { db, instanceId, runScanByHandles, getState } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true, enabled: true })
      const account = makeAccount()
      const failingFetch = mockFetch([
        ...routesFor(account),
        { match: `/api/v1/admin/accounts/${account.id}/action`, status: 403, body: {}, text: 'outside the authorized scopes' },
      ])
      vi.stubGlobal('fetch', failingFetch)
      const first = await runScanByHandles(instanceId, [account.username], false)
      expect(first.warnings?.join(' ')).toMatch(/if this happens again/i)

      // Clean run: threshold raised so no action (and no /action call) fires.
      db.updateScannerConfig(instanceId, { silence_threshold: 1000 })
      vi.stubGlobal('fetch', mockFetch(routesFor(account)))
      const clean = await runScanByHandles(instanceId, [account.username], false)
      expect(clean.warnings).toBeUndefined()

      // Streak was reset, so this failure is a fresh first, not a confirm.
      db.updateScannerConfig(instanceId, { silence_threshold: 0 })
      vi.stubGlobal('fetch', failingFetch)
      const third = await runScanByHandles(instanceId, [account.username], false)

      expect(third.warnings?.join(' ')).toMatch(/if this happens again/i)
      expect(db.getOrCreateScannerConfig(instanceId).enabled).toBe(true)
      expect(getState(instanceId).lastRunError).toBeNull()
    })

    it('does not disable the instance scanner on a scope error from a caller-supplied tokenOverride', async () => {
      const { db, instanceId, runScanByHandles, getState } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true, enabled: true })
      const account = makeAccount()
      const fetchMock = mockFetch([
        ...routesFor(account),
        { match: `/api/v1/admin/accounts/${account.id}/action`, status: 403, body: {}, text: 'outside the authorized scopes' },
      ])
      vi.stubGlobal('fetch', fetchMock)

      // A one-off BYO token from an external caller, not the instance's own.
      const result = await runScanByHandles(instanceId, [account.username], false, {
        tokenOverride: { access_token: 'external-caller-token', scope: 'read admin:read' },
      })

      // Caller learns their token can't act, but the message must not claim
      // the instance's scanner was disabled — it wasn't.
      expect(result.warnings?.join(' ')).toMatch(/admin:write/)
      expect(result.warnings?.join(' ')).not.toMatch(/turned off/)
      // The instance's own scanner stays untouched no matter how many times
      // they retry with the same under-scoped token.
      await runScanByHandles(instanceId, [account.username], false, {
        tokenOverride: { access_token: 'external-caller-token', scope: 'read admin:read' },
      })
      expect(db.getOrCreateScannerConfig(instanceId).enabled).toBe(true)
      expect(getState(instanceId).lastRunError).toBeNull()
    })

    it('does not re-action an account that is already silenced', async () => {
      const { db, instanceId, runScanByHandles } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true })
      const account = makeAccount({ silenced: true })
      const fetchMock = mockFetch(routesFor(account))
      vi.stubGlobal('fetch', fetchMock)

      const result = await runScanByHandles(instanceId, [account.username], false)

      expect(result.actioned).toBe(0)
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/action'))).toBe(false)
    })

    it('does not disturb account_scan_results rows for other accounts (no full-snapshot pruning)', async () => {
      const { db, instanceId, runScanByHandles } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true })

      await db.upsertAccountScanResult({
        instanceId,
        accountId: 'other-account',
        scanRunId: 123,
        username: 'someoneelse',
        score: 10,
        rawScore: 10,
        reasons: [],
        predictedAction: 'none',
        didAction: false,
        accountStatus: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
        inviteRequest: null,
        dns: null,
      })

      const account = makeAccount()
      const fetchMock = mockFetch([
        ...routesFor(account),
        { match: `/api/v1/admin/accounts/${account.id}/action`, status: 200, body: {} },
      ])
      vi.stubGlobal('fetch', fetchMock)

      await runScanByHandles(instanceId, [account.username], false)

      expect(await db.getAccountScanResult(instanceId, 'other-account')).not.toBeNull()
      expect(await db.getAccountScanResult(instanceId, account.id)).not.toBeNull()
    })
  })

  describe('isScanning lock (shared with runScan)', () => {
    // Regression: a webhook-triggered run used to have no lock, so it
    // could race an in-flight runScan() and both apply the action,
    // recording separate scanner_actions rows under different triggers.
    it('a real run does nothing and takes no Mastodon action while a scan is already in progress', async () => {
      const { db, instanceId, runScanByHandles, getState } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true })
      const account = makeAccount()
      const fetchMock = mockFetch([
        ...routesFor(account),
        { match: `/api/v1/admin/accounts/${account.id}/action`, status: 200, body: {} },
      ])
      vi.stubGlobal('fetch', fetchMock)

      // Simulate an interval/manual/api runScan() already holding the lock.
      getState(instanceId).isScanning = true

      const result = await runScanByHandles(instanceId, [account.username], false, { trigger: 'webhook' })

      expect(result).toEqual({ checked: 0, actioned: 0, dry_run: false, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0 })
      expect(fetchMock).not.toHaveBeenCalled()
      expect(await db.getScannerActionsForAccount(instanceId, account.id)).toHaveLength(0)
    })

    it('a dry run (preview) is not blocked by a scan already in progress', async () => {
      const { db, instanceId, runScanByHandles, getState } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true })
      const account = makeAccount()
      const fetchMock = mockFetch(routesFor(account))
      vi.stubGlobal('fetch', fetchMock)

      getState(instanceId).isScanning = true

      const result = await runScanByHandles(instanceId, [account.username])

      expect(result.dry_run).toBe(true)
      expect(result.checked).toBe(1)
      expect(result.preview[0].predicted_action).toBe('silenced')
    })

    it('releases the lock after a real run completes, so a subsequent real run proceeds normally', async () => {
      const { db, instanceId, runScanByHandles, getState } = await setup()
      db.updateScannerConfig(instanceId, { silence_threshold: 0, silence_enabled: true })
      const account = makeAccount()
      const fetchMock = mockFetch([
        ...routesFor(account),
        { match: `/api/v1/admin/accounts/${account.id}/action`, status: 200, body: {} },
      ])
      vi.stubGlobal('fetch', fetchMock)

      await runScanByHandles(instanceId, [account.username], false)
      expect(getState(instanceId).isScanning).toBe(false)

      const second = await runScanByHandles(instanceId, [account.username], false)
      expect(second.checked).toBe(1)
    })
  })
})
