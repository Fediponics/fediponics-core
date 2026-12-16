import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdminAccount } from './scanner-types.js'
import { SIGNALS_MAX_REQUEST_BYTES } from '../shared/signals-api.js'

process.env.DB_PATH = ':memory:'

const { createRemoteSignalsHook, chunkForRequest, registerRemoteSignalsHook } = await import('./signals-remote-hook.js')
const { getScannerScoringHook, setScannerScoringHook } = await import('./scanner-hooks.js')

function adminAccount(id: string, over: { display_name?: string; note?: string } = {}): AdminAccount {
  return {
    id, username: `user${id}`, domain: null, email: `${id}@mail.example`, created_at: '', ip: '198.51.100.7',
    ips: [{ ip: '198.51.100.7', used_at: '' }], confirmed: true, suspended: false, silenced: false, disabled: false,
    approved: true, invite_request: 'Please let me in', invited_by_account: null,
    account: {
      display_name: over.display_name ?? 'Name', note: over.note ?? '', avatar: '', header: '', bot: false,
      fields: [{ name: 'Site', value: 'https://x.example', verified_at: null }],
      followers_count: 0, following_count: 0, statuses_count: 0, created_at: '', last_status_at: null,
    },
  }
}

type Reply = { status: number; body?: unknown }

// A fetch that records each request and answers from `reply`.
function fakeFetch(reply: (path: string, body: { accounts?: { id: string }[]; account_ids?: string[] }) => Reply) {
  const calls: { url: string; headers: Record<string, string>; body: { accounts?: { id: string }[]; account_ids?: string[] } }[] = []
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    calls.push({ url, headers: init.headers as Record<string, string>, body })
    const { status, body: out } = reply(url.split('/').pop()!, body)
    return new Response(status === 204 ? null : JSON.stringify(out ?? {}), { status, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

const ctx = (accounts: AdminAccount[]) => ({ instanceId: 'i1', instanceUrl: 'https://self.example', accounts })

function hookWith(fetchImpl: typeof fetch) {
  return createRemoteSignalsHook({ baseUrl: 'https://signals.example/', apiKey: 'fps_test', instanceDomain: 'self.example', fetchImpl })
}

describe('remote shared signals hook', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('sends the key, the locked domain and only the fingerprint fields', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: { contributions: {} } }))
    await hookWith(fetchImpl).scoreBatch(ctx([adminAccount('1')]))
    expect(calls[0].url).toBe('https://signals.example/signals/v1/score')
    expect(calls[0].headers.Authorization).toBe('Bearer fps_test')
    expect(calls[0].headers['X-Instance-Domain']).toBe('self.example')
    expect(calls[0].body.accounts).toEqual([{
      id: '1', username: 'user1', invite_request: 'Please let me in',
      account: { display_name: 'Name', note: '', fields: [{ name: 'Site', value: 'https://x.example' }] },
    }])
    expect(JSON.stringify(calls[0].body)).not.toMatch(/mail\.example|198\.51\.100\.7/)
  })

  it('does not send an account the server would skip', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: { contributions: {}, skipped: [] } }))
    const out = await hookWith(fetchImpl).scoreBatch(ctx([adminAccount('1', { note: 'x'.repeat(10_001) }), adminAccount('2')]))
    expect(calls[0].body.accounts!.map((a) => a.id)).toEqual(['2'])
    // Left unscored, so approvals hold off for it alone.
    expect([...out.unscored ?? []]).toEqual(['1'])
  })

  it('stops at sharing_off, which only the instance\'s settings can fix', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const accounts = Array.from({ length: 60 }, (_, i) => adminAccount(String(i)))
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 403, body: { error: 'Off', code: 'sharing_off' } }))
    await hookWith(fetchImpl).scoreBatch(ctx(accounts))
    expect(calls).toHaveLength(1)
  })

  it('merges contributions across chunks and drops malformed or unasked-for ones', async () => {
    const accounts = Array.from({ length: 60 }, (_, i) => adminAccount(String(i)))
    const { fetchImpl, calls } = fakeFetch((_, body) => ({
      status: 200,
      body: {
        contributions: {
          [body.accounts![0].id]: { score: 30, reasons: ['Display name reused'], signals: [{ key: 'crossDisplayName', score: 30 }] },
          [body.accounts![1].id]: { score: 'lots', reasons: [], signals: [] },
          stranger: { score: 50, reasons: ['x'], signals: [{ key: 'crossBio', score: 50 }] },
        },
      },
    }))
    const out = await hookWith(fetchImpl).scoreBatch(ctx(accounts))
    expect(calls).toHaveLength(2)
    expect([...out.keys()]).toEqual(['0', '50'])
    expect(out.get('0')).toEqual({ score: 30, reasons: ['Display name reused'], signals: [{ key: 'crossDisplayName', score: 30 }] })
  })

  it('stops a batch at a refusal that would repeat, and reports it', async () => {
    const accounts = Array.from({ length: 120 }, (_, i) => adminAccount(String(i)))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 403, body: { error: 'Turned off', code: 'lookup_revoked' } }))
    const hook = hookWith(fetchImpl)
    expect((await hook.scoreBatch(ctx(accounts))).size).toBe(0)
    expect(calls).toHaveLength(1)
    expect(hook.status().score).toMatchObject({ ok: false, code: 'lookup_revoked', error: 'Turned off' })
    // Logged once per change, not per batch.
    await hook.scoreBatch(ctx(accounts))
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('keeps going after a server error, and never throws when the API is unreachable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const accounts = Array.from({ length: 60 }, (_, i) => adminAccount(String(i)))
    let n = 0
    const { fetchImpl, calls } = fakeFetch((_, body) => (n++ === 0
      ? { status: 500, body: { error: 'Internal server error' } }
      : { status: 200, body: { contributions: { [body.accounts![0].id]: { score: 10, reasons: ['r'], signals: [{ key: 'k', score: 10 }] } } } }))
    expect([...(await hookWith(fetchImpl).scoreBatch(ctx(accounts))).keys()]).toEqual(['50'])
    expect(calls).toHaveLength(2)

    const down = vi.fn(async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
    const hook = hookWith(down)
    expect((await hook.scoreBatch(ctx(accounts))).size).toBe(0)
    await expect(hook.recordActioned!(ctx(accounts))).resolves.toBeUndefined()
    expect(await hook.heldAccountIds!({ instanceId: 'i1', instanceUrl: 'https://self.example', among: ['1'] })).toEqual([])
    expect(hook.status().score?.error).toBe('fetch failed')
  })

  it('stops a batch when the API is unreachable or rate limited, so an outage can\'t stall a scan', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const accounts = Array.from({ length: 120 }, (_, i) => adminAccount(String(i)))
    const down = vi.fn(async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
    await hookWith(down).scoreBatch(ctx(accounts))
    expect(down).toHaveBeenCalledTimes(1)

    const { fetchImpl, calls } = fakeFetch(() => ({ status: 429, body: { error: 'Too many requests', code: 'rate_limited' } }))
    await hookWith(fetchImpl).scoreBatch(ctx(accounts))
    expect(calls).toHaveLength(1)
  })

  it('marks the batch unscored when the API went unanswered, but not when it refused the account', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const accounts = [adminAccount('1'), adminAccount('2')]
    const unscored = async (f: typeof fetch) => [...(await hookWith(f).scoreBatch(ctx(accounts))).unscored ?? []]
    const down = vi.fn(async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
    expect(await unscored(down)).toEqual(['1', '2'])
    expect(await unscored(fakeFetch(() => ({ status: 500, body: {} })).fetchImpl)).toEqual(['1', '2'])
    expect(await unscored(fakeFetch(() => ({ status: 400, body: { error: 'Too big', code: 'invalid_request' } })).fetchImpl)).toEqual(['1', '2'])
    expect(await unscored(fakeFetch(() => ({ status: 429, body: { error: 'Slow down', code: 'rate_limited' } })).fetchImpl)).toEqual(['1', '2'])
    // Out of lookups for today: the signals exist, we just couldn't get them.
    expect(await unscored(fakeFetch(() => ({ status: 429, body: { error: 'Daily limit', code: 'daily_limit' } })).fetchImpl)).toEqual(['1', '2'])
    expect(await unscored(fakeFetch(() => ({ status: 403, body: { error: 'Not yet approved', code: 'not_approved' } })).fetchImpl)).toEqual([])
    expect(await unscored(fakeFetch(() => ({ status: 200, body: { contributions: {} } })).fetchImpl)).toEqual([])
  })

  it('marks accounts the server skipped as unscored', async () => {
    const { fetchImpl } = fakeFetch(() => ({ status: 200, body: { contributions: {}, skipped: ['2', 'not-ours'] } }))
    const out = await hookWith(fetchImpl).scoreBatch(ctx([adminAccount('1'), adminAccount('2')]))
    expect([...out.unscored ?? []]).toEqual(['2'])
  })

  it('treats "not approved" as a quiet stop for contributions', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const accounts = Array.from({ length: 60 }, (_, i) => adminAccount(String(i)))
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 403, body: { error: 'Not yet approved', code: 'not_approved' } }))
    const hook = hookWith(fetchImpl)
    await hook.recordActioned!(ctx(accounts))
    expect(calls).toHaveLength(1)
    expect(hook.status().actioned?.code).toBe('not_approved')
  })

  it('lists held ids and retracts reversals in id chunks', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => String(i))
    const { fetchImpl, calls } = fakeFetch((path, body) => (path === 'held'
      ? { status: 200, body: { account_ids: body.account_ids!.slice(0, 1) } }
      : { status: 204 }))
    const hook = hookWith(fetchImpl)
    expect(await hook.heldAccountIds!({ instanceId: 'i1', instanceUrl: 'https://self.example', among: ids })).toEqual(['0', '200'])
    await hook.recordReversed!({ instanceId: 'i1', instanceUrl: 'https://self.example', accountIds: ids })
    expect(calls.map((c) => c.url.split('/').pop())).toEqual(['held', 'held', 'reversed', 'reversed'])
  })

  it('keeps the held ids it already got when the API fails partway', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ids = Array.from({ length: 250 }, (_, i) => String(i))
    let n = 0
    const fetchImpl = vi.fn(async () => {
      if (n++ > 0) throw new TypeError('fetch failed')
      return new Response(JSON.stringify({ account_ids: ['0', 'not-asked', 7] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    // Only well-formed ids come back; the second chunk never answered, so none of its ids are held.
    expect(await hookWith(fetchImpl).heldAccountIds!({ instanceId: 'i1', instanceUrl: 'https://self.example', among: ids }))
      .toEqual(['0', 'not-asked'])
  })
})

describe('chunkForRequest', () => {
  const envelope = (accounts: string[]) => ({ accounts })

  it('splits by count', () => {
    expect(chunkForRequest(['a', 'b', 'c'], 2, envelope)).toEqual([['a', 'b'], ['c']])
  })

  it('splits by size, and drops an item too big to send alone', () => {
    const big = 'x'.repeat(SIGNALS_MAX_REQUEST_BYTES / 2)
    const huge = 'y'.repeat(SIGNALS_MAX_REQUEST_BYTES)
    const chunks = chunkForRequest([big, big, huge, 'small'], 50, envelope)
    expect(chunks.map((c) => c.length)).toEqual([1, 2])
    for (const c of chunks) expect(JSON.stringify(envelope(c)).length).toBeLessThanOrEqual(SIGNALS_MAX_REQUEST_BYTES)
  })
})

describe('registerRemoteSignalsHook', () => {
  afterEach(() => { setScannerScoringHook(null); vi.restoreAllMocks() })

  it('registers nothing without a key', () => {
    expect(registerRemoteSignalsHook({})).toBe(false)
    expect(getScannerScoringHook()).toBeNull()
  })

  it('needs INSTANCE_DOMAIN, since the key is locked to it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(registerRemoteSignalsHook({ FEDIPONICS_API_KEY: 'fps_x' })).toBe(false)
    expect(warn).toHaveBeenCalled()
    expect(registerRemoteSignalsHook({ FEDIPONICS_API_KEY: 'fps_x', INSTANCE_DOMAIN: 'self.example' })).toBe(true)
    expect(getScannerScoringHook()).not.toBeNull()
  })

  it('tells the settings page whether a key is set, with no calls made yet', async () => {
    // A fresh copy: registering is once per process, and earlier tests registered one.
    vi.resetModules()
    const fresh = await import('./signals-remote-hook.js')
    expect(fresh.registerRemoteSignalsHook({})).toBe(false)
    expect(fresh.getRemoteSignalsStatus()).toEqual({ configured: false, calls: {} })
    fresh.registerRemoteSignalsHook({ FEDIPONICS_API_KEY: 'fps_x', INSTANCE_DOMAIN: 'self.example' })
    expect(fresh.getRemoteSignalsStatus()).toEqual({ configured: true, calls: {} })
    const { setScannerScoringHook: clear } = await import('./scanner-hooks.js')
    clear(null)
  })
})
