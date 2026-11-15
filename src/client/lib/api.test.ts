import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  apiFetch, apiSend, onRateLimitUpdate, registerForbiddenHandler, wasElevationHandled, parseApiError, friendlyApiError,
  alertApiError, HandledApiError, ELEVATION_REQUIRED, MASTODON_403,
} from './api.js'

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

describe('apiSend', () => {
  it('sends `json` as a JSON body', async () => {
    let captured: RequestInit | undefined
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      captured = init
      return Promise.resolve(new Response('{}', { status: 200 }))
    }))

    await apiSend('/api/test', { method: 'POST', json: { a: 1 } })

    expect(captured?.body).toBe('{"a":1}')
    expect((captured?.headers as Headers).get('Content-Type')).toBe('application/json')
  })

  it('throws the parsed API error on a non-ok response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Domain already blocked' }), { status: 422 })))

    await expect(apiSend('/api/test', { method: 'DELETE' })).rejects.toThrow('Domain already blocked')
  })
})

describe('apiFetch — refused requests (403)', () => {
  function stubWindow(confirmAnswer: boolean) {
    const win = {
      confirm: vi.fn(() => confirmAnswer),
      location: { pathname: '/scanner', search: '?tab=1', hash: '#x', href: '' },
    }
    vi.stubGlobal('window', win)
    return win
  }
  const refuse = (body: object) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 403 })))

  it('offers to grant write access and sends the user to Mastodon, back to where they were', async () => {
    const win = stubWindow(true)
    refuse({ error: ELEVATION_REQUIRED, detail: 'Suspending needs admin:write.' })

    const res = await apiFetch('/api/x', { method: 'POST' })

    expect(win.confirm).toHaveBeenCalledWith(expect.stringContaining('Suspending needs admin:write.'))
    expect(win.location.href).toBe(`/auth/elevate?return_to=${encodeURIComponent('/scanner?tab=1#x')}`)
    expect(wasElevationHandled(res)).toBe(true)
    // The caller still gets an unread body.
    expect(await res.json()).toMatchObject({ error: ELEVATION_REQUIRED })
  })

  it('stays put when the user declines', async () => {
    const win = stubWindow(false)
    refuse({ error: ELEVATION_REQUIRED })
    await apiFetch('/api/x', { method: 'POST' })
    expect(win.location.href).toBe('')
  })

  it('never prompts for a silent request', async () => {
    const win = stubWindow(true)
    refuse({ error: ELEVATION_REQUIRED })
    const res = await apiFetch('/api/x', { method: 'POST', silent: true })
    expect(win.confirm).not.toHaveBeenCalled()
    expect(wasElevationHandled(res)).toBe(false)
  })

  it('hands a refusal with a registered code to its handler, with the server\'s message', async () => {
    stubWindow(true)
    const handler = vi.fn()
    registerForbiddenHandler('test_gate', handler)
    refuse({ error: 'Confirm your authority first.', code: 'test_gate' })

    const res = await apiFetch('/api/x')

    expect(handler).toHaveBeenCalledWith('Confirm your authority first.')
    expect(wasElevationHandled(res)).toBe(true)
  })

  it('apiSend marks an already-prompted refusal so alertApiError stays quiet', async () => {
    stubWindow(false)
    const alert = vi.fn()
    vi.stubGlobal('alert', alert)
    refuse({ error: ELEVATION_REQUIRED })

    const err = await apiSend('/api/x', { method: 'POST' }).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(HandledApiError)
    alertApiError(err, 'Failed')
    expect(alert).not.toHaveBeenCalled()
  })

  it('leaves an unrecognised or unreadable 403 to the caller', async () => {
    const win = stubWindow(true)
    const handler = vi.fn()
    registerForbiddenHandler('test_other', handler)
    refuse({ error: 'Nope', code: 'unregistered' })
    const res = await apiFetch('/api/x')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 403 })))
    const res2 = await apiFetch('/api/x')

    expect(handler).not.toHaveBeenCalled()
    expect(win.confirm).not.toHaveBeenCalled()
    expect(wasElevationHandled(res)).toBe(false)
    expect(wasElevationHandled(res2)).toBe(false)
  })
})

describe('parseApiError / friendlyApiError', () => {
  it('uses the server\'s error, or the raw text when the body is not JSON', async () => {
    expect(await parseApiError(new Response(JSON.stringify({ error: 'Bad tier' }), { status: 400 }))).toBe('Bad tier')
    expect(await parseApiError(new Response('Gateway timeout', { status: 504 }))).toBe('Gateway timeout')
  })

  it('never shows a proxy\'s HTML error page as the message', async () => {
    const html = '<!DOCTYPE html> <html><head><title>fediponics.com | 502: Bad gateway</title></head></html>'
    expect(await parseApiError(new Response(html, { status: 502 })))
      .toBe('The server returned an error (502). Please try again in a few minutes.')
  })

  it('turns an elevation refusal into its explanation', async () => {
    expect(await parseApiError(new Response(JSON.stringify({ error: ELEVATION_REQUIRED, detail: 'Needs admin:write.' })))).toBe('Needs admin:write.')
    expect(await parseApiError(new Response(JSON.stringify({ error: ELEVATION_REQUIRED })))).toMatch(/needs write access/)
  })

  it('explains a Mastodon 403 as a missing admin role', async () => {
    const msg = await parseApiError(new Response(JSON.stringify({ error: 'Mastodon returned 403' })))
    expect(msg).toBe(MASTODON_403)
    expect(friendlyApiError(msg)).toMatch(/requires Admin role/)
    expect(friendlyApiError('Something else')).toBe('Something else')
  })
})
