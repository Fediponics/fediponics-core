// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useApiKeyState } from './useApiKeyState.ts'

const ENDPOINT = '/api/scanner/ipqs-key'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => vi.unstubAllGlobals())

function mockFetchOnce(ok: boolean, body: unknown = {}) {
  // parseApiError reads res.text(); success paths read res.json(). Provide both.
  ;(fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    ok, status: ok ? 200 : 400, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers(),
  })
}

describe('useApiKeyState', () => {
  it('starts with no key and an empty input', () => {
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))
    expect(result.current.hasKey).toBe(false)
    expect(result.current.maskedKey).toBeNull()
    expect(result.current.keyInput).toBe('')
    expect(result.current.saving).toBe(false)
  })

  it('fetchState syncs hasKey/maskedKey from the response', async () => {
    mockFetchOnce(true, { has_key: true, masked_key: 'sk-***abcd' })
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))

    await act(async () => { await result.current.fetchState() })

    expect(result.current.hasKey).toBe(true)
    expect(result.current.maskedKey).toBe('sk-***abcd')
    expect(fetch).toHaveBeenCalledWith(ENDPOINT, {})
  })

  it('fetchState leaves state unchanged when the response is not ok', async () => {
    mockFetchOnce(false)
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))

    await act(async () => { await result.current.fetchState() })

    expect(result.current.hasKey).toBe(false)
    expect(result.current.maskedKey).toBeNull()
  })

  it('setKeyInput updates the input value', () => {
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))
    act(() => result.current.setKeyInput('my-secret-key'))
    expect(result.current.keyInput).toBe('my-secret-key')
  })

  it('saveKey posts the trimmed key, syncs state, and clears the input on success', async () => {
    mockFetchOnce(true, { has_key: true, masked_key: 'sk-***wxyz' })
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))
    act(() => result.current.setKeyInput('  my-key  '))

    await act(async () => { await result.current.saveKey() })

    const [url, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(url).toBe(ENDPOINT)
    expect(init.method).toBe('POST')
    expect(init.headers.get('Content-Type')).toBe('application/json')
    expect(init.body).toBe(JSON.stringify({ api_key: 'my-key' }))
    expect(result.current.hasKey).toBe(true)
    expect(result.current.maskedKey).toBe('sk-***wxyz')
    expect(result.current.keyInput).toBe('')
    expect(result.current.saving).toBe(false)
  })

  it('saveKey sends null when the trimmed input is empty', async () => {
    mockFetchOnce(true, { has_key: false, masked_key: null })
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))
    act(() => result.current.setKeyInput('   '))

    await act(async () => { await result.current.saveKey() })

    const body = JSON.parse((fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body)
    expect(body).toEqual({ api_key: null })
  })

  it('saveKey keeps the input and does not sync when the response is not ok', async () => {
    mockFetchOnce(false)
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))
    act(() => result.current.setKeyInput('my-key'))

    await act(async () => { await result.current.saveKey() })

    expect(result.current.keyInput).toBe('my-key')
    expect(result.current.hasKey).toBe(false)
    expect(result.current.saving).toBe(false)
  })

  it('saveKey surfaces the server error message on a 400 (via shared parseApiError)', async () => {
    ;(fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, status: 400, text: async () => JSON.stringify({ error: 'AbuseIPDB API key looks malformed (expected ~80 characters)' }), headers: new Headers() })
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))
    act(() => result.current.setKeyInput('too-short'))

    await act(async () => { await result.current.saveKey() })

    expect(result.current.error).toBe('AbuseIPDB API key looks malformed (expected ~80 characters)')
  })

  it('surfaces a plain-text error body when it is not JSON', async () => {
    ;(fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, status: 500, text: async () => 'Internal Server Error', headers: new Headers() })
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))
    act(() => result.current.setKeyInput('whatever'))

    await act(async () => { await result.current.saveKey() })

    expect(result.current.error).toBe('Internal Server Error')
  })

  it('clears a prior error once a save succeeds', async () => {
    ;(fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, status: 400, text: async () => JSON.stringify({ error: 'bad key' }), headers: new Headers() })
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))
    act(() => result.current.setKeyInput('bad'))
    await act(async () => { await result.current.saveKey() })
    expect(result.current.error).toBe('bad key')

    mockFetchOnce(true, { has_key: true, masked_key: 'sk-***good' })
    act(() => result.current.setKeyInput('a-valid-looking-key'))
    await act(async () => { await result.current.saveKey() })
    expect(result.current.error).toBeNull()
    expect(result.current.hasKey).toBe(true)
  })

  it('reports a network error when the request throws', async () => {
    ;(fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))
    act(() => result.current.setKeyInput('my-key'))

    await act(async () => { await result.current.saveKey() })

    expect(result.current.error).toBe('Network error, please try again')
    expect(result.current.saving).toBe(false)
  })

  it('saving is true while saveKey is in flight', async () => {
    let resolveFetch: (v: unknown) => void = () => {}
    ;(fetch as ReturnType<typeof vi.fn>).mockReturnValueOnce(new Promise(resolve => { resolveFetch = resolve }))
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))

    let savePromise: Promise<void>
    act(() => { savePromise = result.current.saveKey() })
    await waitFor(() => expect(result.current.saving).toBe(true))

    resolveFetch({ ok: true, json: async () => ({ has_key: true, masked_key: 'x' }) })
    await act(async () => { await savePromise })
    expect(result.current.saving).toBe(false)
  })

  it('removeKey posts a null key and syncs state on success', async () => {
    mockFetchOnce(true, { has_key: false, masked_key: null })
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))

    await act(async () => { await result.current.removeKey() })

    const [url, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(url).toBe(ENDPOINT)
    expect(init.method).toBe('POST')
    expect(init.headers.get('Content-Type')).toBe('application/json')
    expect(init.body).toBe(JSON.stringify({ api_key: null }))
    expect(result.current.hasKey).toBe(false)
    expect(result.current.maskedKey).toBeNull()
    expect(result.current.saving).toBe(false)
  })

  it('removeKey does not sync when the response is not ok', async () => {
    mockFetchOnce(true, { has_key: true, masked_key: 'sk-***initial' })
    const { result } = renderHook(() => useApiKeyState(ENDPOINT))
    await act(async () => { await result.current.fetchState() })

    mockFetchOnce(false)
    await act(async () => { await result.current.removeKey() })

    expect(result.current.hasKey).toBe(true)
    expect(result.current.maskedKey).toBe('sk-***initial')
  })
})
