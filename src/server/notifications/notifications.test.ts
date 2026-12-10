import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import dns from 'dns'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// All tests in this file stub the SSRF helper + undici fetch so dispatch never
// hits the network or attempts DNS. The hardened dispatcher path is exercised
// for real in ssrf-level tests; here we focus on routing + payload shape.
vi.mock('../ssrf.js', async () => {
  const actual = await vi.importActual<typeof import('../ssrf.js')>('../ssrf.js')
  return {
    ...actual,
    assertPublicHostname: vi.fn().mockResolvedValue(undefined),
  }
})
vi.mock('undici', async () => {
  const actual = await vi.importActual<typeof import('undici')>('undici')
  return { ...actual, fetch: vi.fn() }
})

async function loadModules() {
  vi.resetModules()
  const { initEncryption } = await import('../encryption.js')
  initEncryption()
  const db = await import('../db/index.js')
  const notifications = await import('./index.js')
  const slack = await import('./slack.js')
  const discord = await import('./discord.js')
  const zulip = await import('./zulip.js')
  const render = await import('./render.js')
  const undici = await import('undici')
  const ssrf = await import('../ssrf.js')
  return { db, notifications, slack, discord, zulip, render, undici, ssrf }
}

function fetchMock(undici: { fetch: unknown }): Mock {
  return undici.fetch as Mock
}

// Single top-level afterEach so mock state doesn't leak between describe blocks.
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })

describe('renderEvent', () => {
  it('produces a sane RenderedMessage for a scanner suspension', async () => {
    const { render } = await loadModules()
    const msg = render.renderEvent({
      kind: 'scanner_action',
      instanceId: '1',
      instanceUrl: 'https://example.social',
      action: 'suspended',
      source: 'scanner', trigger: null,
      accountId: 'a1',
      username: 'alice',
      score: 95,
      rawScore: 88,
      reasons: ['Disposable email', 'IPQS fraud score 92'],
      beforeState: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
      thresholds: { silence: 70, freeze: 85, suspend: 95 },
      actorUsername: null,
    })
    expect(msg.title).toContain('🚫')
    expect(msg.title).toContain('@alice')
    expect(msg.title).toContain('example.social')
    expect(msg.scoreLine).toBe('Score: 95 (raw 88)')
    expect(msg.thresholdLine).toContain('silence 70')
    expect(msg.reasons).toEqual(['Disposable email', 'IPQS fraud score 92'])
    expect(msg.color).toBe('red')
    expect(msg.beforeStateLine).toBeNull()  // all flags healthy, nothing to show
  })

  it('falls back to accountId when username is null and omits the score line', async () => {
    const { render } = await loadModules()
    const msg = render.renderEvent({
      kind: 'scanner_action',
      instanceId: '1',
      instanceUrl: 'https://example.social',
      action: 'unsuspended',
      source: 'admin', trigger: null,
      accountId: 'acct-99',
      username: null,
      score: null,
      rawScore: null,
      reasons: null,
      beforeState: null,
      thresholds: null,
      actorUsername: null,
    })
    expect(msg.title).toContain('acct-99')
    expect(msg.scoreLine).toBeNull()
    expect(msg.thresholdLine).toBeNull()
    expect(msg.beforeStateLine).toBeNull()
    expect(msg.color).toBe('blue')
  })

  it('builds a deep link to the per-account view when APP_URL is set', async () => {
    process.env.APP_URL = 'https://app.example.com'
    const { render } = await loadModules()
    const msg = render.renderEvent({
      kind: 'scanner_action',
      instanceId: '1',
      instanceUrl: 'https://example.social',
      action: 'silenced',
      source: 'scanner', trigger: null,
      accountId: 'a',
      username: 'a',
      score: 70,
      rawScore: 70,
      reasons: [],
      beforeState: null,
      thresholds: null,
      actorUsername: null,
    })
    expect(msg.link).toBe('https://app.example.com/example.social/accounts/a')
    delete process.env.APP_URL
  })

  it('includes the actor username in the source line for admin actions', async () => {
    const { render } = await loadModules()
    const msg = render.renderEvent({
      kind: 'scanner_action',
      instanceId: '1',
      instanceUrl: 'https://example.social',
      action: 'unsuspended',
      source: 'admin', trigger: null,
      accountId: 'a',
      username: 'alice',
      score: null,
      rawScore: null,
      reasons: null,
      beforeState: null,
      thresholds: null,
      actorUsername: 'mod_bob',
    })
    expect(msg.sourceLine).toBe('Source: admin (manual, by @mod_bob)')
  })

  it('falls back to plain "admin" when actorUsername is null', async () => {
    const { render } = await loadModules()
    const msg = render.renderEvent({
      kind: 'scanner_action',
      instanceId: '1',
      instanceUrl: 'https://example.social',
      action: 'unsuspended',
      source: 'admin', trigger: null,
      accountId: 'a',
      username: 'alice',
      score: null,
      rawScore: null,
      reasons: null,
      beforeState: null,
      thresholds: null,
      actorUsername: null,
    })
    expect(msg.sourceLine).toBe('Source: admin (manual)')
  })
})

describe('slack/discord payload escaping', () => {
  it('escapes Slack link sentinels so usernames cannot synthesise <url|text> links', async () => {
    const { slack } = await loadModules()
    const payload = slack.buildSlackPayload({
      title: '🚫 Suspended @evil <http://x|click> on a.test',
      summary: '...',
      reasons: ['contains <bracket> & ampersand'],
      scoreLine: null,
      thresholdLine: null,
      beforeStateLine: null,
      sourceLine: 'Source: scanner',
      link: null,
      color: 'red',
    })
    const json = JSON.stringify(payload)
    expect(json).not.toMatch(/<http:\/\/x\|click>/)
    expect(json).toContain('&lt;')
    expect(json).toContain('&gt;')
    expect(json).toContain('&amp;')
  })

  it('escapes Discord markdown and disables all mention parsing', async () => {
    const { discord } = await loadModules()
    const payload = discord.buildDiscordPayload({
      title: '🚫 Suspended @everyone [link](http://x) on a.test',
      summary: '...',
      reasons: ['has **bold** and `code`'],
      scoreLine: null,
      thresholdLine: null,
      beforeStateLine: null,
      sourceLine: 'Source: scanner',
      link: null,
      color: 'red',
    }) as { allowed_mentions: { parse: string[] }; embeds: { title: string; fields: { value: string }[] }[] }
    expect(payload.allowed_mentions).toEqual({ parse: [] })
    expect(payload.embeds[0].title).not.toContain('[link](http://x)')
    expect(payload.embeds[0].title).toContain('\\[link\\]')
    expect(payload.embeds[0].fields.find(f => f.value.includes('bold'))?.value).toContain('\\*\\*')
  })

  it('clamps Discord embed title to 256 chars and field values to 1024', async () => {
    const { discord } = await loadModules()
    const longTitle = 'X'.repeat(500)
    const longReason = 'Y'.repeat(2000)
    const payload = discord.buildDiscordPayload({
      title: longTitle,
      summary: '...',
      reasons: [longReason],
      scoreLine: null,
      thresholdLine: null,
      beforeStateLine: null,
      sourceLine: 'Source: scanner',
      link: null,
      color: 'red',
    }) as { embeds: { title: string; fields: { value: string }[] }[] }
    expect(payload.embeds[0].title.length).toBeLessThanOrEqual(256)
    const reasonsField = payload.embeds[0].fields.find(f => f.value.includes('Y'))!
    expect(reasonsField.value.length).toBeLessThanOrEqual(1024)
    expect(reasonsField.value.endsWith('…')).toBe(true)
  })
})

describe('notify()', () => {
  let hooks: typeof import('../entitlements-hooks.js') | undefined
  afterEach(() => { hooks?.setEntitlementsHook(null); hooks = undefined })

  it('is a no-op when there are no enabled channels', async () => {
    const { db, notifications, undici } = await loadModules()
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    void notifications.notify({
      kind: 'scanner_action', instanceId, instanceUrl: 'https://a.test',
      action: 'silenced', source: 'scanner', trigger: null, accountId: 'a', username: 'a',
      score: 75, rawScore: 75, reasons: [], beforeState: null, thresholds: null, actorUsername: null,
    })
    await new Promise(r => setImmediate(r))
    expect(fetchMock(undici)).not.toHaveBeenCalled()
  })

  it('skips disabled channels and dispatches to enabled ones only', async () => {
    const { db, notifications, undici } = await loadModules()
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    const enabled = await db.addNotificationChannel(instanceId, 'slack', 'on', 'https://hooks.slack.com/services/ON')
    const disabled = await db.addNotificationChannel(instanceId, 'slack', 'off', 'https://hooks.slack.com/services/OFF')
    await db.updateNotificationChannel(disabled.id, instanceId, { enabled: false })

    fetchMock(undici).mockResolvedValue(new Response('ok', { status: 200 }))
    void notifications.notify({
      kind: 'scanner_action', instanceId, instanceUrl: 'https://a.test',
      action: 'silenced', source: 'scanner', trigger: null, accountId: 'a', username: 'a',
      score: 75, rawScore: 75, reasons: [], beforeState: null, thresholds: null, actorUsername: null,
    })
    // Wait for the per-channel queue tail to drain.
    await new Promise(r => setTimeout(r, 10))

    expect(fetchMock(undici)).toHaveBeenCalledTimes(1)
    expect(fetchMock(undici).mock.calls[0][0]).toBe('https://hooks.slack.com/services/ON')

    const after = (await db.listNotificationChannels(instanceId)).find(c => c.id === enabled.id)!
    expect(after.last_sent_at).not.toBeNull()
    expect(after.last_error).toBeNull()
  })

  it('sends nothing when the instance is not entitled to notifications', async () => {
    const { db, notifications, undici } = await loadModules()
    hooks = await import('../entitlements-hooks.js')
    const instanceId = globalThis.crypto.randomUUID()
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(instanceId, 'https://a.test', 'cid', 'csec')
    await db.addNotificationChannel(instanceId, 'slack', 'on', 'https://hooks.slack.com/services/ON')
    hooks.setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: 60, actionLogRetentionDays: 7, webhookScanningEnabled: true, customListsEnabled: true,
      onboardingEnabled: false, externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: false, timelineScanEnabled: true,
    }))

    fetchMock(undici).mockResolvedValue(new Response('ok', { status: 200 }))
    void notifications.notify({
      kind: 'scanner_action', instanceId, instanceUrl: 'https://a.test',
      action: 'silenced', source: 'scanner', trigger: null, accountId: 'a', username: 'a',
      score: 75, rawScore: 75, reasons: [], beforeState: null, thresholds: null, actorUsername: null,
    })
    await new Promise(r => setTimeout(r, 10))

    expect(fetchMock(undici)).not.toHaveBeenCalled()
  })

  it('resolves instead of rejecting when the entitlement lookup throws', async () => {
    const { notifications, undici } = await loadModules()
    hooks = await import('../entitlements-hooks.js')
    hooks.setEntitlementsHook(() => { throw new Error('database is locked') })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(notifications.notify({
      kind: 'scanner_action', instanceId: globalThis.crypto.randomUUID(), instanceUrl: 'https://a.test',
      action: 'silenced', source: 'scanner', trigger: null, accountId: 'a', username: 'a',
      score: 75, rawScore: 75, reasons: [], beforeState: null, thresholds: null, actorUsername: null,
    })).resolves.toBeUndefined()
    expect(fetchMock(undici)).not.toHaveBeenCalled()
  })
})

describe('matrix dispatch', () => {
  it('PUTs an m.room.message to the homeserver send endpoint with a Bearer token', async () => {
    const { db, notifications, undici } = await loadModules()
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    await db.addNotificationChannel(instanceId, 'matrix', 'mods', 'https://matrix.example.org', {
      room: '!abc:example.org', token: 'syt_secret',
    })

    fetchMock(undici).mockResolvedValue(new Response('{}', { status: 200 }))
    void notifications.notify({
      kind: 'scanner_action', instanceId, instanceUrl: 'https://a.test',
      action: 'suspended', source: 'scanner', trigger: null, accountId: 'a', username: 'alice',
      score: 90, rawScore: 90, reasons: ['Disposable email'], beforeState: null, thresholds: null, actorUsername: null,
    })
    await new Promise(r => setTimeout(r, 10))

    expect(fetchMock(undici)).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock(undici).mock.calls[0] as [string, { method: string; headers: Record<string, string>; body: string }]
    expect(url).toMatch(/^https:\/\/matrix\.example\.org\/_matrix\/client\/v3\/rooms\/!abc%3Aexample\.org\/send\/m\.room\.message\//)
    expect(opts.method).toBe('PUT')
    expect(opts.headers.Authorization).toBe('Bearer syt_secret')
    const sent = JSON.parse(opts.body) as { msgtype: string; formatted_body: string }
    expect(sent.msgtype).toBe('m.notice')
    expect(sent.formatted_body).toContain('<li>Disposable email</li>')
  })

  it('preserves a path prefix on the homeserver URL', async () => {
    const { db, notifications, undici } = await loadModules()
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    // Homeserver mounted under a path — origin stripping would break this.
    await db.addNotificationChannel(instanceId, 'matrix', 'mods', 'https://example.org/matrix/', {
      room: '!abc:example.org', token: 'syt_secret',
    })
    fetchMock(undici).mockResolvedValue(new Response('{}', { status: 200 }))
    void notifications.notify({
      kind: 'scanner_action', instanceId, instanceUrl: 'https://a.test',
      action: 'suspended', source: 'scanner', trigger: null, accountId: 'a', username: 'alice',
      score: 90, rawScore: 90, reasons: [], beforeState: null, thresholds: null, actorUsername: null,
    })
    await new Promise(r => setTimeout(r, 10))

    const [url] = fetchMock(undici).mock.calls[0] as [string]
    expect(url).toMatch(/^https:\/\/example\.org\/matrix\/_matrix\//)
  })

  it('generates a unique transaction id per send', async () => {
    const { db, notifications, undici } = await loadModules()
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    await db.addNotificationChannel(instanceId, 'matrix', 'mods', 'https://matrix.example.org', {
      room: '!abc:example.org', token: 'syt_secret',
    })
    fetchMock(undici).mockResolvedValue(new Response('{}', { status: 200 }))
    const event = {
      kind: 'scanner_action' as const, instanceId, instanceUrl: 'https://a.test',
      action: 'suspended' as const, source: 'scanner' as const, trigger: null, accountId: 'a', username: 'alice',
      score: 90, rawScore: 90, reasons: [], beforeState: null, thresholds: null, actorUsername: null,
    }
    void notifications.notify(event)
    void notifications.notify(event)
    await new Promise(r => setTimeout(r, 20))
    expect(fetchMock(undici)).toHaveBeenCalledTimes(2)
    const url0 = fetchMock(undici).mock.calls[0][0] as string
    const url1 = fetchMock(undici).mock.calls[1][0] as string
    expect(url0).not.toBe(url1)
  })
})

describe('sendTest()', () => {
  let env: Awaited<ReturnType<typeof loadModules>>
  beforeEach(async () => { env = await loadModules() })

  it('returns ok:true on a 2xx response', async () => {
    const r = globalThis.crypto.randomUUID();
    env.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    const ch = await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
    const full = (await env.db.getNotificationChannel(ch.id, instanceId))!

    fetchMock(env.undici).mockResolvedValueOnce(new Response('ok', { status: 200 }))
    const result = await env.notifications.sendTest(full, 'https://a.test')
    expect(result).toEqual({ ok: true })
  })

  it('returns ok:false with the HTTP body on a non-2xx response', async () => {
    const r = globalThis.crypto.randomUUID();
    env.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    const ch = await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
    const full = (await env.db.getNotificationChannel(ch.id, instanceId))!

    fetchMock(env.undici).mockResolvedValueOnce(new Response('no_service', { status: 404 }))
    const result = await env.notifications.sendTest(full, 'https://a.test')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('HTTP 404')
  })

  it('returns ok:false with an SSRF reason when the helper rejects', async () => {
    const r = globalThis.crypto.randomUUID();
    env.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    const ch = await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
    const full = (await env.db.getNotificationChannel(ch.id, instanceId))!

    ;(env.ssrf.assertPublicHostname as Mock).mockRejectedValueOnce(new env.ssrf.SsrfBlockedError('Refusing private host'))
    const result = await env.notifications.sendTest(full, 'https://a.test')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('Refusing private host')
  })

  it('unwraps a SsrfBlockedError nested in err.cause (rebind via dispatcher)', async () => {
    // Simulates the production case where the hardened agent's lookup callback
    // throws SsrfBlockedError → undici wraps it in a generic fetch-failed
    // TypeError whose .cause is the original. The dispatch helper must walk
    // the chain so the recorded reason is the real one, not "fetch failed".
    const r = globalThis.crypto.randomUUID();
    env.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    const ch = await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
    const full = (await env.db.getNotificationChannel(ch.id, instanceId))!

    const inner = new env.ssrf.SsrfBlockedError('Refusing private IP after rebind: x.test → 10.0.0.1')
    const wrapped = new TypeError('fetch failed', { cause: inner })
    fetchMock(env.undici).mockRejectedValueOnce(wrapped)
    const result = await env.notifications.sendTest(full, 'https://a.test')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('after rebind')
  })

  it('retries a 429 using the body retry_after and succeeds once the limit clears', async () => {
    const r = globalThis.crypto.randomUUID();
    env.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    const ch = await env.db.addNotificationChannel(instanceId, 'discord', 'x', 'https://discord.com/api/webhooks/A/B')
    const full = (await env.db.getNotificationChannel(ch.id, instanceId))!

    fetchMock(env.undici)
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'rate limited', retry_after: 0, global: false, code: 40062 }), { status: 429 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    const result = await env.notifications.sendTest(full, 'https://a.test')
    expect(result).toEqual({ ok: true })
    expect(fetchMock(env.undici)).toHaveBeenCalledTimes(2)
  })

  it('retries a 429 using the Retry-After header when the body has no retry_after', async () => {
    const r = globalThis.crypto.randomUUID();
    env.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    const ch = await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
    const full = (await env.db.getNotificationChannel(ch.id, instanceId))!

    fetchMock(env.undici)
      .mockResolvedValueOnce(new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    const result = await env.notifications.sendTest(full, 'https://a.test')
    expect(result).toEqual({ ok: true })
    expect(fetchMock(env.undici)).toHaveBeenCalledTimes(2)
  })

  it('gives up after MAX_429_RETRIES and reports the 429 as a failure', async () => {
    const r = globalThis.crypto.randomUUID();
    env.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    const ch = await env.db.addNotificationChannel(instanceId, 'discord', 'x', 'https://discord.com/api/webhooks/A/B')
    const full = (await env.db.getNotificationChannel(ch.id, instanceId))!

    fetchMock(env.undici).mockResolvedValue(new Response(JSON.stringify({ message: 'rate limited', retry_after: 0, global: false, code: 40062 }), { status: 429 }))
    const result = await env.notifications.sendTest(full, 'https://a.test')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('HTTP 429')
    // Initial attempt + 3 retries = 4 total calls before giving up.
    expect(fetchMock(env.undici)).toHaveBeenCalledTimes(4)
  })
})

describe('hardenedLookup — all:true branch', () => {
  afterEach(() => vi.restoreAllMocks())

  it('filters out private addresses and returns only public ones', async () => {
    const { notifications } = await loadModules()
    vi.spyOn(dns, 'lookup').mockImplementation(
      ((_h: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
        if (opts.all) cb(null, [{ address: '10.0.0.1', family: 4 }, { address: '93.184.216.34', family: 4 }])
      }) as unknown as typeof dns.lookup,
    )
    const addrs = await new Promise<dns.LookupAddress[]>((resolve, reject) => {
      notifications.hardenedLookup('example.com', { all: true }, (err, ...rest) => {
        if (err) reject(err)
        else resolve(rest[0] as unknown as dns.LookupAddress[])
      })
    })
    expect(addrs).toEqual([{ address: '93.184.216.34', family: 4 }])
  })

  it('calls back with SsrfBlockedError when all resolved addresses are private', async () => {
    const { notifications, ssrf } = await loadModules()
    vi.spyOn(dns, 'lookup').mockImplementation(
      ((_h: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
        if (opts.all) cb(null, [{ address: '192.168.1.1', family: 4 }])
      }) as unknown as typeof dns.lookup,
    )
    const err = await new Promise<unknown>(resolve => {
      notifications.hardenedLookup('internal.corp', { all: true }, (e) => resolve(e))
    })
    expect(err).toBeInstanceOf(ssrf.SsrfBlockedError)
    expect((err as Error).message).toContain('192.168.1.1')
  })
})

describe('renderEvent — beforeStateLine', () => {
  it('includes previously-set flags when beforeState has truthy fields', async () => {
    const { render } = await loadModules()
    const msg = render.renderEvent({
      kind: 'scanner_action',
      instanceId: '1',
      instanceUrl: 'https://example.social',
      action: 'suspended',
      source: 'scanner', trigger: null,
      accountId: 'a1',
      username: 'alice',
      score: 95,
      rawScore: 95,
      reasons: [],
      beforeState: { suspended: false, silenced: true, disabled: false, approved: true, confirmed: true },
      thresholds: null,
      actorUsername: null,
    })
    expect(msg.beforeStateLine).toBe('Previously: silenced')
  })

  it('returns null when all beforeState flags are healthy', async () => {
    const { render } = await loadModules()
    const msg = render.renderEvent({
      kind: 'scanner_action',
      instanceId: '1',
      instanceUrl: 'https://example.social',
      action: 'suspended',
      source: 'scanner', trigger: null,
      accountId: 'a1',
      username: 'alice',
      score: 95,
      rawScore: 95,
      reasons: [],
      beforeState: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
      thresholds: null,
      actorUsername: null,
    })
    expect(msg.beforeStateLine).toBeNull()
  })

  it('shows only the pending threshold that decided a reject', async () => {
    const { render } = await loadModules()
    const msg = render.renderEvent({
      kind: 'scanner_action', instanceId: '1', instanceUrl: 'https://example.social',
      action: 'rejected', source: 'scanner', trigger: null, accountId: 'a1', username: 'spam',
      score: 88, rawScore: 88, reasons: [], beforeState: null, actorUsername: null,
      thresholds: { silence: 50, freeze: 75, suspend: 90, reject: 85 },
    })
    expect(msg.thresholdLine).toBe('Thresholds: reject 85')
  })

  it('shows only the pending threshold that decided an approve', async () => {
    const { render } = await loadModules()
    const msg = render.renderEvent({
      kind: 'scanner_action', instanceId: '1', instanceUrl: 'https://example.social',
      action: 'approved', source: 'scanner', trigger: null, accountId: 'a1', username: 'newbie',
      score: 4, rawScore: 4, reasons: [], beforeState: null, actorUsername: null,
      thresholds: { silence: 50, freeze: 75, suspend: 90, approve: 10 },
    })
    expect(msg.thresholdLine).toBe('Thresholds: approve 10')
  })

  it('keeps the ladder thresholds for a silence, freeze or suspend', async () => {
    const { render } = await loadModules()
    const msg = render.renderEvent({
      kind: 'scanner_action', instanceId: '1', instanceUrl: 'https://example.social',
      action: 'silenced', source: 'scanner', trigger: null, accountId: 'a1', username: 'spam',
      score: 60, rawScore: 60, reasons: [], beforeState: null, actorUsername: null,
      thresholds: { silence: 50, freeze: 75, suspend: 90 },
    })
    expect(msg.thresholdLine).toBe('Thresholds: silence 50 · freeze 75 · suspend 90')
  })
})

describe('zulip payload', () => {
  it('produces the same structure as the Slack payload', async () => {
    const { slack, zulip } = await loadModules()
    const msg = {
      title: '🔇 Silenced @alice on example.social',
      summary: 'Silenced @alice on example.social',
      reasons: ['Disposable email'],
      scoreLine: 'Score: 70',
      thresholdLine: 'Thresholds: silence 70 · freeze 85 · suspend 95',
      beforeStateLine: null,
      sourceLine: 'Source: scanner (automated)',
      link: null,
      color: 'orange' as const,
    }
    expect(zulip.buildZulipPayload(msg)).toEqual(slack.buildSlackPayload(msg))
  })
})

describe('notify() — fan-out and guards', () => {
  it('dispatches to all enabled channels', async () => {
    const { db, notifications, undici } = await loadModules()
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    await db.addNotificationChannel(instanceId, 'slack',   'ch1', 'https://hooks.slack.com/services/A')
    await db.addNotificationChannel(instanceId, 'discord', 'ch2', 'https://discord.com/api/webhooks/B/Y')

    fetchMock(undici).mockResolvedValue(new Response('ok', { status: 200 }))
    void notifications.notify({
      kind: 'scanner_action', instanceId, instanceUrl: 'https://a.test',
      action: 'silenced', source: 'scanner', trigger: null, accountId: 'a', username: 'a',
      score: 75, rawScore: 75, reasons: [], beforeState: null, thresholds: null, actorUsername: null,
    })
    await new Promise(r => setTimeout(r, 20))

    expect(fetchMock(undici)).toHaveBeenCalledTimes(2)
    const urls = fetchMock(undici).mock.calls.map((c: unknown[]) => c[0])
    expect(urls).toContain('https://hooks.slack.com/services/A')
    expect(urls).toContain('https://discord.com/api/webhooks/B/Y')
  })

  it('dispatches account_registered only to channels subscribed to it', async () => {
    const { db, notifications, undici } = await loadModules()
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    await db.addNotificationChannel(instanceId, 'slack', 'scanner-only', 'https://hooks.slack.com/services/A')
    await db.addNotificationChannel(
      instanceId, 'discord', 'signups', 'https://discord.com/api/webhooks/B/Y', null, ['account_registered'],
    )

    fetchMock(undici).mockResolvedValue(new Response('ok', { status: 200 }))
    void notifications.notify({
      kind: 'account_registered', instanceId, instanceUrl: 'https://a.test',
      accountId: 'a1', username: 'newbie',
    })
    await new Promise(r => setTimeout(r, 20))

    expect(fetchMock(undici)).toHaveBeenCalledTimes(1)
    expect(fetchMock(undici).mock.calls[0][0]).toBe('https://discord.com/api/webhooks/B/Y')
  })

  it('applies an optional filterChannel on top of the event-kind subscription match', async () => {
    const { db, notifications, undici } = await loadModules()
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    // Both channels subscribe to account_registered; only one also subscribes to scanner_action.
    await db.addNotificationChannel(
      instanceId, 'slack', 'signups-only', 'https://hooks.slack.com/services/A', null, ['account_registered'],
    )
    await db.addNotificationChannel(
      instanceId, 'discord', 'both', 'https://discord.com/api/webhooks/B/Y', null, ['account_registered', 'scanner_action'],
    )

    fetchMock(undici).mockResolvedValue(new Response('ok', { status: 200 }))
    void notifications.notify(
      { kind: 'account_registered', instanceId, instanceUrl: 'https://a.test', accountId: 'a1', username: 'newbie' },
      channel => !channel.events.includes('scanner_action'),
    )
    await new Promise(r => setTimeout(r, 20))

    expect(fetchMock(undici)).toHaveBeenCalledTimes(1)
    expect(fetchMock(undici).mock.calls[0][0]).toBe('https://hooks.slack.com/services/A')
  })

  it('swallows errors when renderEvent throws and never calls fetch', async () => {
    const { db, notifications, undici, render } = await loadModules()
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    const instanceId = r
    await db.addNotificationChannel(instanceId, 'slack', 'ch', 'https://hooks.slack.com/services/X')

    vi.spyOn(render, 'renderEvent').mockImplementation(() => { throw new Error('render exploded') })
    expect(() => notifications.notify({
      kind: 'scanner_action', instanceId, instanceUrl: 'https://a.test',
      action: 'silenced', source: 'scanner', trigger: null, accountId: 'a', username: 'a',
      score: 75, rawScore: 75, reasons: [], beforeState: null, thresholds: null, actorUsername: null,
    })).not.toThrow()
    await new Promise(r => setImmediate(r))
    expect(fetchMock(undici)).not.toHaveBeenCalled()
  })
})
