import { describe, it, expect, vi, afterEach } from 'vitest'
import { apiFetch, onRateLimitUpdate } from './api.js'

afterEach(() => vi.unstubAllGlobals())

function mockFetch(headers: Record<string, string> = {}) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  }))
}

const RATE_LIMIT_HEADERS = {
  'x-ratelimit-limit': '300',
  'x-ratelimit-remaining': '250',
  'x-ratelimit-reset': '2026-05-05T12:05:00.000Z',
}

describe('onRateLimitUpdate', () => {
  it('calls listener with parsed rate limit info when headers are present', async () => {
    const listener = vi.fn()
    const cleanup = onRateLimitUpdate(listener)
    mockFetch(RATE_LIMIT_HEADERS)

    await apiFetch('/api/test')

    expect(listener).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledWith({ limit: 300, remaining: 250, reset: '2026-05-05T12:05:00.000Z' })
    cleanup()
  })

  it('does not call listener when rate limit headers are absent', async () => {
    const listener = vi.fn()
    const cleanup = onRateLimitUpdate(listener)
    mockFetch({})

    await apiFetch('/api/test')

    expect(listener).not.toHaveBeenCalled()
    cleanup()
  })

  it('stops calling listener after cleanup', async () => {
    const listener = vi.fn()
    const cleanup = onRateLimitUpdate(listener)
    cleanup()
    mockFetch(RATE_LIMIT_HEADERS)

    await apiFetch('/api/test')

    expect(listener).not.toHaveBeenCalled()
  })

  it('supports multiple concurrent listeners', async () => {
    const a = vi.fn()
    const b = vi.fn()
    const cleanupA = onRateLimitUpdate(a)
    const cleanupB = onRateLimitUpdate(b)
    mockFetch(RATE_LIMIT_HEADERS)

    await apiFetch('/api/test')

    expect(a).toHaveBeenCalledOnce()
    expect(b).toHaveBeenCalledOnce()
    cleanupA()
    cleanupB()
  })
})

describe('apiFetch', () => {
  it('adds X-Requested-With on POST', async () => {
    let capturedHeaders: Headers | undefined
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      capturedHeaders = init.headers as Headers
      return Promise.resolve({ headers: { get: () => null } })
    }))

    await apiFetch('/api/test', { method: 'POST' })

    expect(capturedHeaders?.get('X-Requested-With')).toBe('XMLHttpRequest')
  })

  it('adds X-Requested-With on PUT, DELETE, PATCH', async () => {
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      let capturedHeaders: Headers | undefined
      vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, init: RequestInit) => {
        capturedHeaders = init.headers as Headers
        return Promise.resolve({ headers: { get: () => null } })
      }))

      await apiFetch('/api/test', { method })

      expect(capturedHeaders?.get('X-Requested-With'), `missing header for ${method}`).toBe('XMLHttpRequest')
    }
  })

  it('does not add X-Requested-With on GET', async () => {
    let capturedInit: RequestInit | undefined
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      capturedInit = init
      return Promise.resolve({ headers: { get: () => null } })
    }))

    await apiFetch('/api/test')

    const headers = new Headers(capturedInit?.headers)
    expect(headers.get('X-Requested-With')).toBeNull()
  })

  it('returns the response from fetch', async () => {
    const fakeResponse = { ok: true, status: 200, headers: { get: () => null } }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse))

    const result = await apiFetch('/api/test')

    expect(result).toBe(fakeResponse)
  })
})
