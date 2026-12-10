import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { verifyToken, __testing } from './bot-scanner-routes.js'
import { normalizeHttpsInstanceUrl } from './instance-lock.js'
import type { instanceFetch } from './ssrf.js'

beforeEach(() => __testing.reset())

describe('normalizeHttpsInstanceUrl', () => {
  it('returns null for missing input', () => {
    expect(normalizeHttpsInstanceUrl(undefined)).toBeNull()
    expect(normalizeHttpsInstanceUrl(null)).toBeNull()
    expect(normalizeHttpsInstanceUrl('')).toBeNull()
  })

  it('returns null for non-https URLs', () => {
    expect(normalizeHttpsInstanceUrl('http://example.social')).toBeNull()
    expect(normalizeHttpsInstanceUrl('ftp://example.social')).toBeNull()
  })

  it('returns null for malformed URLs', () => {
    expect(normalizeHttpsInstanceUrl('not a url')).toBeNull()
    expect(normalizeHttpsInstanceUrl('example.social')).toBeNull()
  })

  it('normalises a valid https URL to lowercase host without trailing slash', () => {
    expect(normalizeHttpsInstanceUrl('https://Example.Social')).toBe('https://example.social')
    expect(normalizeHttpsInstanceUrl('https://example.social/')).toBe('https://example.social')
    expect(normalizeHttpsInstanceUrl('https://example.social/some/path')).toBe('https://example.social')
  })
})

// Builds a minimal mock of the Fetch API's Response for verifyToken tests.
function mockResponse(status: number, body: unknown = {}): globalThis.Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: () => Promise.resolve(body),
  } as unknown as globalThis.Response
}

// Returns a fetch-like function whose responses are dictated by `routes`.
// Each entry matches against a substring of the requested URL — first match
// wins, which lets tests script the two-call verify+probe sequence.
function scriptedFetch(routes: Array<{ match: string; response: globalThis.Response }>): typeof instanceFetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    const hit = routes.find(r => url.includes(r.match))
    if (!hit) throw new Error(`unexpected fetch: ${url}`)
    return hit.response
  }) as unknown as typeof instanceFetch
}

describe('verifyToken', () => {
  const INSTANCE = 'https://example.social'
  const TOKEN = 'test-token'

  it('returns 401 when verify_credentials rejects the token', async () => {
    const fetchImpl = scriptedFetch([
      { match: 'verify_credentials', response: mockResponse(401) },
    ])
    const result = await verifyToken(INSTANCE, TOKEN, fetchImpl)
    expect(result).toEqual({ ok: false, status: 401, error: 'Token rejected by Mastodon' })
  })

  it('returns 403 when the user is not admin or moderator', async () => {
    const fetchImpl = scriptedFetch([
      { match: 'verify_credentials', response: mockResponse(200, { username: 'foo', role: { permissions: '0' } }) },
    ])
    const result = await verifyToken(INSTANCE, TOKEN, fetchImpl)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.status).toBe(403)
    expect(result.error).toMatch(/not an admin/)
  })

  it('returns 403 for a regular user, whose bitmask is non-zero (invite_users), without probing further', async () => {
    const fetchImpl = scriptedFetch([
      { match: 'verify_credentials', response: mockResponse(200, { username: 'foo', role: { permissions: '65536' } }) },
    ])
    const result = await verifyToken(INSTANCE, TOKEN, fetchImpl)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.status).toBe(403)
    expect(result.error).toMatch(/not an admin/)
  })

  it('returns 403 when admin endpoint probe is forbidden (token lacks admin:read)', async () => {
    const fetchImpl = scriptedFetch([
      { match: 'verify_credentials', response: mockResponse(200, { username: 'foo', role: { permissions: '1' } }) },
      { match: '/api/v1/admin/accounts', response: mockResponse(403) },
    ])
    const result = await verifyToken(INSTANCE, TOKEN, fetchImpl)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.status).toBe(403)
    expect(result.error).toMatch(/admin:read/)
  })

  it('returns 502 when verify_credentials network throws', async () => {
    const fetchImpl = (() => Promise.reject(new Error('network down'))) as unknown as typeof instanceFetch
    const result = await verifyToken(INSTANCE, TOKEN, fetchImpl)
    expect(result).toEqual({ ok: false, status: 502, error: 'Failed to reach Mastodon instance' })
  })

  it('returns 502 when verify_credentials returns an unexpected status', async () => {
    const fetchImpl = scriptedFetch([
      { match: 'verify_credentials', response: mockResponse(500) },
    ])
    const result = await verifyToken(INSTANCE, TOKEN, fetchImpl)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.status).toBe(502)
  })

  it('succeeds with username when token is valid and admin probe passes', async () => {
    const fetchImpl = scriptedFetch([
      { match: 'verify_credentials', response: mockResponse(200, { username: 'admin', role: { permissions: '1' } }) },
      { match: '/api/v1/admin/accounts', response: mockResponse(200, []) },
    ])
    const result = await verifyToken(INSTANCE, TOKEN, fetchImpl)
    expect(result).toEqual({ ok: true, username: 'admin', scope: '' })
  })

  it('handles non-numeric role permissions without crashing (treats as no admin)', async () => {
    const fetchImpl = scriptedFetch([
      { match: 'verify_credentials', response: mockResponse(200, { username: 'foo', role: { permissions: 'garbage' } }) },
    ])
    const result = await verifyToken(INSTANCE, TOKEN, fetchImpl)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.status).toBe(403)
  })
})

describe('per-instance rate limit', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-21T12:00:00Z'))
    __testing.reset()
  })
  afterEach(() => vi.useRealTimers())

  it('lets the first call through (no prior timestamp)', () => {
    expect(__testing.check('42')).toBeNull()
  })

  it('blocks the second call within the window and reports retry_after', () => {
    __testing.note('42')
    const retry = __testing.check('42')
    expect(retry).not.toBeNull()
    expect(retry).toBeGreaterThan(0)
    expect(retry).toBeLessThanOrEqual(60)
  })

  it('lets the call through once the 60s window has elapsed', () => {
    __testing.note('42')
    vi.advanceTimersByTime(60_000)
    expect(__testing.check('42')).toBeNull()
  })

  it('reports a smaller retry_after as time passes within the window', () => {
    __testing.note('42')
    vi.advanceTimersByTime(30_000)
    const retry = __testing.check('42')
    expect(retry).not.toBeNull()
    expect(retry).toBeLessThanOrEqual(30)
    expect(retry).toBeGreaterThan(0)
  })

  it('tracks instances independently', () => {
    __testing.note('42')
    expect(__testing.check('42')).not.toBeNull()
    expect(__testing.check('99')).toBeNull()
  })
})
