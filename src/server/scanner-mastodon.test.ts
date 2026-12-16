import { describe, it, expect, vi, afterEach, type Mock } from 'vitest'
import {
  RateLimitError, MastodonHttpError, isOutsideScopesError, isDuplicateEmailError, isRecordNotFoundError,
  isNotPermittedError, isAccountWithoutUserError, isServerError, isInstanceUnavailableError,
  mastodonFetch, mastodonRequest,
  postStatus, uploadMedia, resolveStatusIdFromUrl, resolveAdminAccountByUsername,
} from './scanner-mastodon.js'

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

  it('treats an unreachable instance as transient, like a timeout', async () => {
    const m = await undiciFetchMock()
    m.mockRejectedValue(new TypeError('fetch failed', { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) }))
    const err = await mastodonFetch(INSTANCE, TOKEN, PATH).catch(e => e)
    expect(err).toMatchObject({ name: 'TimeoutError', message: `Could not reach example.social (UND_ERR_CONNECT_TIMEOUT): GET ${PATH}` })
  })

  it('passes other fetch failures through', async () => {
    const m = await undiciFetchMock()
    const failure = new TypeError('fetch failed', { cause: Object.assign(new Error('bad cert'), { code: 'CERT_HAS_EXPIRED' }) })
    m.mockRejectedValue(failure)
    await expect(mastodonFetch(INSTANCE, TOKEN, PATH)).rejects.toBe(failure)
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

  it('treats an unreachable instance as transient, like a timeout', async () => {
    const m = await undiciFetchMock()
    m.mockRejectedValue(new TypeError('fetch failed', { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) }))
    const err = await mastodonRequest(INSTANCE, TOKEN, PATH, 'POST', { type: 'suspend' }).catch((e: unknown) => e)
    expect(err).toMatchObject({ name: 'TimeoutError', message: `Could not reach example.social (UND_ERR_CONNECT_TIMEOUT): POST ${PATH}` })
  })

  it('merges extraHeaders into the request headers', async () => {
    await mockFetch(200, {}, {})
    await mastodonRequest(INSTANCE, TOKEN, PATH, 'POST', { type: 'suspend' }, { 'Idempotency-Key': 'abc' })
    const m = await undiciFetchMock()
    const [, init] = m.mock.calls[0]
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('abc')
  })
})

describe('isOutsideScopesError', () => {
  it('returns true for a 403 whose body mentions authorized scopes', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 403, '{"error":"This action is outside the authorized scopes"}')
    expect(isOutsideScopesError(err)).toBe(true)
  })

  it('returns false for a 403 with a different body (e.g. cannot action an admin)', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 403, '{"error":"Cannot suspend other staff"}')
    expect(isOutsideScopesError(err)).toBe(false)
  })

  it('returns false for non-403 statuses', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 500, 'outside the authorized scopes')
    expect(isOutsideScopesError(err)).toBe(false)
  })

  it('returns false for non-MastodonHttpError values', () => {
    expect(isOutsideScopesError(new Error('outside the authorized scopes'))).toBe(false)
    expect(isOutsideScopesError(null)).toBe(false)
    expect(isOutsideScopesError(undefined)).toBe(false)
  })
})

describe('isDuplicateEmailError', () => {
  it('returns true for a 422 whose body reports a duplicate email', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 422, '{"error":"Validation failed: E-mail address has already been taken"}')
    expect(isDuplicateEmailError(err)).toBe(true)
  })

  it('returns false for a 422 with a different validation error', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 422, '{"error":"Validation failed: Type can\'t be blank"}')
    expect(isDuplicateEmailError(err)).toBe(false)
  })

  it('returns false for non-422 statuses', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 500, 'E-mail address has already been taken')
    expect(isDuplicateEmailError(err)).toBe(false)
  })

  it('returns false for non-MastodonHttpError values', () => {
    expect(isDuplicateEmailError(new Error('E-mail address has already been taken'))).toBe(false)
    expect(isDuplicateEmailError(null)).toBe(false)
    expect(isDuplicateEmailError(undefined)).toBe(false)
  })
})

describe('isRecordNotFoundError', () => {
  it('returns true for a 404 reporting a missing record', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 404, '{"error":"Record not found"}')
    expect(isRecordNotFoundError(err)).toBe(true)
  })

  it('returns false for non-404 statuses', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 500, 'Record not found')
    expect(isRecordNotFoundError(err)).toBe(false)
  })

  it('returns false for a 404 with a different body', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 404, '{"error":"Not Found"}')
    expect(isRecordNotFoundError(err)).toBe(false)
  })

  it('returns false for non-MastodonHttpError values', () => {
    expect(isRecordNotFoundError(new Error('Record not found'))).toBe(false)
    expect(isRecordNotFoundError(null)).toBe(false)
    expect(isRecordNotFoundError(undefined)).toBe(false)
  })
})

describe('isAccountWithoutUserError', () => {
  it('returns true for the bare 403 Forbidden from require_local_account!', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/reject', 403, '{"error":"Forbidden"}')
    expect(isAccountWithoutUserError(err)).toBe(true)
  })

  it('returns false for policy and scope 403s and other statuses', () => {
    expect(isAccountWithoutUserError(new MastodonHttpError('POST', '/x', 403, '{"error":"This action is not allowed"}'))).toBe(false)
    expect(isAccountWithoutUserError(new MastodonHttpError('POST', '/x', 403, '{"error":"This action is outside the authorized scopes"}'))).toBe(false)
    expect(isAccountWithoutUserError(new MastodonHttpError('POST', '/x', 404, '{"error":"Forbidden"}'))).toBe(false)
    expect(isAccountWithoutUserError(new Error('Forbidden'))).toBe(false)
  })
})

describe('isNotPermittedError', () => {
  it('returns true for a 403 policy refusal', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 403, '{"error":"This action is not allowed"}')
    expect(isNotPermittedError(err)).toBe(true)
  })

  it('returns false for a 403 scope error', () => {
    const err = new MastodonHttpError('POST', '/api/v1/admin/accounts/1/action', 403, '{"error":"This action is outside the authorized scopes"}')
    expect(isNotPermittedError(err)).toBe(false)
  })

  it('returns false for non-403 statuses and non-MastodonHttpError values', () => {
    expect(isNotPermittedError(new MastodonHttpError('POST', '/x', 422, 'This action is not allowed'))).toBe(false)
    expect(isNotPermittedError(new Error('This action is not allowed'))).toBe(false)
    expect(isNotPermittedError(null)).toBe(false)
  })
})

describe('postStatus', () => {
  const INSTANCE = 'https://example.social'
  const TOKEN = 'test-token'

  it('sends the Idempotency-Key header and returns the status id and real created_at', async () => {
    await mockFetch(200, {}, { id: '12345', created_at: '2026-06-28T12:00:00.000Z' })
    const { id, createdAt } = await postStatus(INSTANCE, TOKEN, 'Welcome!', 'public', 'onboarding-1-99')
    expect(id).toBe('12345')
    // createdAt comes from the status (so an idempotency dedupe hit reports the
    // original post time), not "now".
    expect(createdAt).toBe(Math.floor(Date.parse('2026-06-28T12:00:00.000Z') / 1000))
    const m = await undiciFetchMock()
    const [url, init] = m.mock.calls[0]
    expect(url).toBe(`${INSTANCE}/api/v1/statuses`)
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('onboarding-1-99')
  })

  it('omits the Idempotency-Key header when no key is given', async () => {
    await mockFetch(200, {}, { id: '12345', created_at: '2026-06-28T12:00:00.000Z' })
    await postStatus(INSTANCE, TOKEN, 'Welcome!', 'public')
    const m = await undiciFetchMock()
    const [, init] = m.mock.calls[0]
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBeUndefined()
  })

  it('includes media_ids in the body when provided, and omits it when empty', async () => {
    await mockFetch(200, {}, { id: '1', created_at: '2026-06-28T12:00:00.000Z' })
    await postStatus(INSTANCE, TOKEN, 'Hi', 'public', undefined, ['media-1', 'media-2'])
    await postStatus(INSTANCE, TOKEN, 'Hi', 'public', undefined, [])
    const m = await undiciFetchMock()
    const firstBody = JSON.parse((m.mock.calls[0][1].body) as string)
    expect(firstBody.media_ids).toEqual(['media-1', 'media-2'])
    const secondBody = JSON.parse((m.mock.calls[1][1].body) as string)
    expect(secondBody.media_ids).toBeUndefined()
  })

  it('includes quoted_status_id in the body when provided', async () => {
    await mockFetch(200, {}, { id: '1', created_at: '2026-06-28T12:00:00.000Z' })
    await postStatus(INSTANCE, TOKEN, 'Check this out', 'public', undefined, undefined, '999')
    const m = await undiciFetchMock()
    const body = JSON.parse((m.mock.calls[0][1].body) as string)
    expect(body.quoted_status_id).toBe('999')
  })

  it('reports quoteAttached: true when the response includes a quote object', async () => {
    await mockFetch(200, {}, { id: '1', created_at: '2026-06-28T12:00:00.000Z', quote: { state: 'accepted', quoted_status: {} } })
    const { quoteAttached } = await postStatus(INSTANCE, TOKEN, 'Hi', 'public', undefined, undefined, '999')
    expect(quoteAttached).toBe(true)
  })

  it('reports quoteAttached: false when a quote was requested but the response has none (e.g. pre-4.5 server)', async () => {
    await mockFetch(200, {}, { id: '1', created_at: '2026-06-28T12:00:00.000Z' })
    const { quoteAttached } = await postStatus(INSTANCE, TOKEN, 'Hi', 'public', undefined, undefined, '999')
    expect(quoteAttached).toBe(false)
  })

  it('reports quoteAttached: null when no quote was requested', async () => {
    await mockFetch(200, {}, { id: '1', created_at: '2026-06-28T12:00:00.000Z' })
    const { quoteAttached } = await postStatus(INSTANCE, TOKEN, 'Hi', 'public')
    expect(quoteAttached).toBeNull()
  })

  it('returns the status url from the response', async () => {
    await mockFetch(200, {}, { id: '1', created_at: '2026-06-28T12:00:00.000Z', url: 'https://example.social/@bot/1' })
    const { url } = await postStatus(INSTANCE, TOKEN, 'Hi', 'public')
    expect(url).toBe('https://example.social/@bot/1')
  })

  it('returns url: null when the response has no url', async () => {
    await mockFetch(200, {}, { id: '1', created_at: '2026-06-28T12:00:00.000Z' })
    const { url } = await postStatus(INSTANCE, TOKEN, 'Hi', 'public')
    expect(url).toBeNull()
  })

  it('nulls out a non-http(s) url rather than passing it through as-is', async () => {
    await mockFetch(200, {}, { id: '1', created_at: '2026-06-28T12:00:00.000Z', url: 'javascript:alert(1)' })
    const { url } = await postStatus(INSTANCE, TOKEN, 'Hi', 'public')
    expect(url).toBeNull()
  })
})

describe('uploadMedia', () => {
  const INSTANCE = 'https://example.social'
  const TOKEN = 'test-token'

  it('posts multipart form data with the file and description, and returns the media id', async () => {
    await mockFetch(200, {}, { id: 'media-1' })
    const result = await uploadMedia(INSTANCE, TOKEN, Buffer.from('fake-bytes'), 'image/png', 'A cat')
    expect(result).toEqual({ id: 'media-1' })

    const m = await undiciFetchMock()
    const [url, init] = m.mock.calls[0]
    expect(url).toBe(`${INSTANCE}/api/v2/media`)
    expect(init.method).toBe('POST')
    const body = init.body as FormData
    expect(body.get('description')).toBe('A cat')
    expect((body.get('file') as File).type).toBe('image/png')
  })

  it('omits the description field when none is given', async () => {
    await mockFetch(200, {}, { id: 'media-1' })
    await uploadMedia(INSTANCE, TOKEN, Buffer.from('fake-bytes'), 'image/png', null)
    const m = await undiciFetchMock()
    const [, init] = m.mock.calls[0]
    const body = init.body as FormData
    expect(body.get('description')).toBeNull()
  })

  it('throws RateLimitError on 429', async () => {
    await mockFetch(429, { 'x-ratelimit-reset': '2026-05-05T12:05:00.000Z' })
    await expect(uploadMedia(INSTANCE, TOKEN, Buffer.from('x'), 'image/png', null)).rejects.toThrow(RateLimitError)
  })

  it('throws MastodonHttpError on other non-ok statuses', async () => {
    await mockFetch(422, {}, {})
    await expect(uploadMedia(INSTANCE, TOKEN, Buffer.from('x'), 'image/png', null))
      .rejects.toThrow(`Mastodon POST /api/v2/media → 422`)
  })
})

describe('resolveStatusIdFromUrl', () => {
  const INSTANCE = 'https://example.social'
  const TOKEN = 'test-token'

  it('extracts the id directly from a local status URL without making a request', async () => {
    const m = await undiciFetchMock()
    const id = await resolveStatusIdFromUrl(INSTANCE, TOKEN, `${INSTANCE}/@admin/123456789`)
    expect(id).toBe('123456789')
    expect(m).not.toHaveBeenCalled()
  })

  it('resolves a remote URL via the search API', async () => {
    await mockFetch(200, {}, { statuses: [{ id: '999' }] })
    const id = await resolveStatusIdFromUrl(INSTANCE, TOKEN, 'https://other.social/@user/999')
    expect(id).toBe('999')
    const m = await undiciFetchMock()
    const [url] = m.mock.calls[0]
    expect(url).toContain('/api/v2/search?')
    expect(url).toContain(encodeURIComponent('https://other.social/@user/999'))
  })

  it('returns null when the search finds no matching status', async () => {
    await mockFetch(200, {}, { statuses: [] })
    const id = await resolveStatusIdFromUrl(INSTANCE, TOKEN, 'https://other.social/@user/gone')
    expect(id).toBeNull()
  })

  it('returns null for an unparseable URL without making a request', async () => {
    const m = await undiciFetchMock()
    const id = await resolveStatusIdFromUrl(INSTANCE, TOKEN, 'not a url')
    expect(id).toBeNull()
    expect(m).not.toHaveBeenCalled()
  })
})

describe('resolveAdminAccountByUsername', () => {
  const INSTANCE = 'https://example.social'
  const TOKEN = 'test-token'

  it('returns the matching account (case-insensitive)', async () => {
    await mockFetch(200, {}, [{ id: '1', username: 'Alice' }])
    const result = await resolveAdminAccountByUsername(INSTANCE, TOKEN, 'alice')
    expect(result).toEqual({ id: '1', username: 'Alice' })
  })

  it('returns null when no account matches', async () => {
    await mockFetch(200, {}, [{ id: '1', username: 'bob' }])
    const result = await resolveAdminAccountByUsername(INSTANCE, TOKEN, 'alice')
    expect(result).toBeNull()
  })

  it('returns null (rather than throwing) when the response body is not an array', async () => {
    await mockFetch(200, {}, { error: 'unexpected shape' })
    const result = await resolveAdminAccountByUsername(INSTANCE, TOKEN, 'alice')
    expect(result).toBeNull()
  })

  it('propagates RateLimitError to the caller', async () => {
    await mockFetch(429, { 'x-ratelimit-reset': '2026-05-05T12:05:00.000Z' })
    await expect(resolveAdminAccountByUsername(INSTANCE, TOKEN, 'alice')).rejects.toThrow(RateLimitError)
  })

  it('finds the exact match even when a newer, prefix-colliding account sorts first (Mastodon\'s username filter is a prefix match, not exact)', async () => {
    // Mastodon's admin username filter is `LIKE 'value%'`, id-desc by
    // default, so looking up "bob" can return "bob2" (created later, so it
    // sorts first) ahead of the actual "bob" account. A limit of 1 would
    // have returned only "bob2" and missed the real match entirely.
    await mockFetch(200, {}, [{ id: '2', username: 'bob2' }, { id: '1', username: 'bob' }])
    const result = await resolveAdminAccountByUsername(INSTANCE, TOKEN, 'bob')
    expect(result).toEqual({ id: '1', username: 'bob' })
  })
})

describe('MastodonHttpError message', () => {
  it('includes a JSON error body', () => {
    const err = new MastodonHttpError('POST', '/x', 422, '{"error":"nope"}')
    expect(err.message).toBe('Mastodon POST /x → 422: {"error":"nope"}')
  })

  it('leaves an HTML error page out of the message but keeps it on body', () => {
    const html = '<!DOCTYPE html>\n<html><body>oops</body></html>'
    const err = new MastodonHttpError('POST', '/x', 500, html)
    expect(err.message).toBe('Mastodon POST /x → 500: HTML error page')
    expect(err.body).toBe(html)
  })
})

describe('isServerError', () => {
  it('is true for a 5xx MastodonHttpError only', () => {
    expect(isServerError(new MastodonHttpError('POST', '/x', 500))).toBe(true)
    expect(isServerError(new MastodonHttpError('POST', '/x', 503))).toBe(true)
    expect(isServerError(new MastodonHttpError('POST', '/x', 422))).toBe(false)
    expect(isServerError(new Error('500'))).toBe(false)
  })
})

describe('isInstanceUnavailableError', () => {
  it('is true for 502/503/504 MastodonHttpErrors only', () => {
    expect(isInstanceUnavailableError(new MastodonHttpError('GET', '/x', 502))).toBe(true)
    expect(isInstanceUnavailableError(new MastodonHttpError('GET', '/x', 503))).toBe(true)
    expect(isInstanceUnavailableError(new MastodonHttpError('GET', '/x', 504))).toBe(true)
    expect(isInstanceUnavailableError(new MastodonHttpError('GET', '/x', 500))).toBe(false)
    expect(isInstanceUnavailableError(new Error('503'))).toBe(false)
  })
})
