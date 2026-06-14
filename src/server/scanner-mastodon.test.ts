import { describe, it, expect, vi, afterEach, type Mock } from 'vitest'
import { RateLimitError, mastodonFetch, mastodonRequest, fetchReversedAccountIds } from './scanner-mastodon.js'

// scanner-mastodon now routes through undici's fetch (via the hardened
// dispatcher in ssrf.ts), so we mock undici rather than the global fetch.
vi.mock('undici', async () => {
  const actual = await vi.importActual<typeof import('undici')>('undici')
  return { ...actual, fetch: vi.fn() }
})

async function undiciFetchMock(): Promise<Mock> {
  const undici = await import('undici')
  return undici.fetch as unknown as Mock
}

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

async function mockFetch(status: number, headers: Record<string, string> = {}, body?: unknown) {
  const m = await undiciFetchMock()
  m.mockResolvedValue({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json: () => Promise.resolve(body ?? {}),
    text: () => Promise.resolve(''),
  })
}

describe('RateLimitError', () => {
  it('parses the reset time from the header', () => {
    const reset = '2026-05-05T12:05:00.000Z'
    const err = new RateLimitError(reset)
    expect(err).toBeInstanceOf(RateLimitError)
    expect(err.resetAt).toEqual(new Date(reset))
  })

  it('falls back to ~5 minutes from now when header is null', () => {
    const before = Date.now()
    const err = new RateLimitError(null)
    const after = Date.now()
    expect(err.resetAt.getTime()).toBeGreaterThanOrEqual(before + 5 * 60 * 1000 - 100)
    expect(err.resetAt.getTime()).toBeLessThanOrEqual(after + 5 * 60 * 1000 + 100)
  })
})

describe('mastodonFetch', () => {
  const INSTANCE = 'https://example.social'
  const TOKEN = 'test-token'
  const PATH = '/api/v1/admin/accounts'

  it('throws RateLimitError on 429', async () => {
    await mockFetch(429, { 'x-ratelimit-reset': '2026-05-05T12:05:00.000Z' })
    await expect(mastodonFetch(INSTANCE, TOKEN, PATH)).rejects.toThrow(RateLimitError)
  })

  it('includes the header reset time in the thrown error', async () => {
    const reset = '2026-05-05T12:05:00.000Z'
    await mockFetch(429, { 'x-ratelimit-reset': reset })
    const err = await mastodonFetch(INSTANCE, TOKEN, PATH).catch(e => e)
    expect(err.resetAt).toEqual(new Date(reset))
  })

  it('falls back to ~5min when 429 has no reset header', async () => {
    await mockFetch(429, {})
    const before = Date.now()
    const err = await mastodonFetch(INSTANCE, TOKEN, PATH).catch(e => e)
    expect(err.resetAt.getTime()).toBeGreaterThanOrEqual(before + 5 * 60 * 1000 - 100)
  })

  it('throws a plain Error on other non-ok statuses', async () => {
    await mockFetch(500)
    await expect(mastodonFetch(INSTANCE, TOKEN, PATH))
      .rejects.toThrow(`Mastodon GET ${PATH} → 500`)
  })

  it('rejects off-instance URLs', async () => {
    await expect(mastodonFetch(INSTANCE, TOKEN, 'https://evil.example/steal'))
      .rejects.toThrow('Refusing off-instance URL')
  })
})

describe('mastodonRequest', () => {
  const INSTANCE = 'https://example.social'
  const TOKEN = 'test-token'
  const PATH = '/api/v1/admin/accounts/1/action'

  it('throws RateLimitError on 429', async () => {
    await mockFetch(429, { 'x-ratelimit-reset': '2026-05-05T12:05:00.000Z' })
    await expect(mastodonRequest(INSTANCE, TOKEN, PATH, 'POST', { type: 'suspend' }))
      .rejects.toThrow(RateLimitError)
  })

  it('includes the header reset time in the thrown error', async () => {
    const reset = '2026-05-05T12:05:00.000Z'
    await mockFetch(429, { 'x-ratelimit-reset': reset })
    const err = await mastodonRequest(INSTANCE, TOKEN, PATH, 'POST', { type: 'suspend' }).catch((e: unknown) => e)
    expect((err as { resetAt: Date }).resetAt).toEqual(new Date(reset))
  })

  it('throws a plain Error on other non-ok statuses', async () => {
    await mockFetch(403)
    await expect(mastodonRequest(INSTANCE, TOKEN, PATH, 'POST', { type: 'suspend' }))
      .rejects.toThrow(`Mastodon POST ${PATH} → 403`)
  })
})

describe('fetchReversedAccountIds', () => {
  const INSTANCE = 'https://example.social'
  const TOKEN = 'test-token'

  it('re-throws RateLimitError instead of swallowing it', async () => {
    await mockFetch(429, { 'x-ratelimit-reset': '2026-05-05T12:05:00.000Z' })
    await expect(fetchReversedAccountIds(INSTANCE, TOKEN)).rejects.toThrow(RateLimitError)
  })

  it('swallows non-RateLimitError errors and returns empty set', async () => {
    const m = await undiciFetchMock()
    m.mockRejectedValue(new Error('network error'))
    const result = await fetchReversedAccountIds(INSTANCE, TOKEN)
    expect(result).toBeInstanceOf(Set)
    expect(result.size).toBe(0)
  })

  it('returns IDs of manually reversed accounts', async () => {
    const logs = [
      { action: 'unsuspend', target_account: { id: '42' } },
      { action: 'unsilence', target_account: { id: '99' } },
      { action: 'suspend', target_account: { id: '77' } },
    ]
    await mockFetch(200, { link: '' }, logs)
    const result = await fetchReversedAccountIds(INSTANCE, TOKEN)
    expect(result.has('42')).toBe(true)
    expect(result.has('99')).toBe(true)
    expect(result.has('77')).toBe(false)
  })
})
