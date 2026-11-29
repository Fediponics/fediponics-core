// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useAuthState, AUTH_REFRESH_EVENT } from './useAuthState.ts'
import type { AuthStatus } from '../auth-types.ts'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => vi.unstubAllGlobals())

function mockAuthResponse(data: AuthStatus) {
  ;(fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ json: async () => data })
}

describe('useAuthState', () => {
  it('starts with a null auth state', () => {
    mockAuthResponse({ authenticated: false })
    const { result } = renderHook(() => useAuthState())
    expect(result.current.auth).toBeNull()
  })

  it('fetches /auth/status on mount and populates auth', async () => {
    mockAuthResponse({ authenticated: true, username: 'alice', instance_url: 'https://mastodon.example' })
    const { result } = renderHook(() => useAuthState())

    await waitFor(() => expect(result.current.auth).not.toBeNull())
    expect(fetch).toHaveBeenCalledWith('/auth/status')
    expect(result.current.auth).toEqual({ authenticated: true, username: 'alice', instance_url: 'https://mastodon.example' })
  })

  it('calls the onAuthChange callback with the fetched data', async () => {
    mockAuthResponse({ authenticated: true, username: 'bob' })
    const onAuthChange = vi.fn()
    renderHook(() => useAuthState(onAuthChange))

    await waitFor(() => expect(onAuthChange).toHaveBeenCalledWith({ authenticated: true, username: 'bob' }))
  })

  it('uses the latest onAuthChange callback even without re-invoking checkAuth', async () => {
    mockAuthResponse({ authenticated: false })
    const first = vi.fn()
    const second = vi.fn()
    const { result, rerender } = renderHook(({ cb }) => useAuthState(cb), { initialProps: { cb: first } })
    await waitFor(() => expect(result.current.auth).not.toBeNull())
    expect(first).toHaveBeenCalledTimes(1)

    rerender({ cb: second })
    mockAuthResponse({ authenticated: true, username: 'carol' })
    await act(async () => { await result.current.checkAuth() })

    expect(second).toHaveBeenCalledWith({ authenticated: true, username: 'carol' })
    expect(first).toHaveBeenCalledTimes(1)
  })

  it('checkAuth can be called again to refresh the state', async () => {
    mockAuthResponse({ authenticated: false })
    const { result } = renderHook(() => useAuthState())
    await waitFor(() => expect(result.current.auth).toEqual({ authenticated: false }))

    mockAuthResponse({ authenticated: true, username: 'dave' })
    await act(async () => { await result.current.checkAuth() })

    expect(result.current.auth).toEqual({ authenticated: true, username: 'dave' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('re-fetches when something announces the auth state changed', async () => {
    mockAuthResponse({ authenticated: true, username: 'eve' })
    const { result } = renderHook(() => useAuthState())
    await waitFor(() => expect(result.current.auth).not.toBeNull())

    mockAuthResponse({ authenticated: true, username: 'eve', entitlements: { scannerStats: true } as never })
    act(() => { window.dispatchEvent(new Event(AUTH_REFRESH_EVENT)) })

    await waitFor(() => expect(result.current.auth?.entitlements).toEqual({ scannerStats: true }))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('re-fetches when the tab becomes visible again, but not when it is hidden', async () => {
    mockAuthResponse({ authenticated: true })
    const { result } = renderHook(() => useAuthState())
    await waitFor(() => expect(result.current.auth).not.toBeNull())

    const setVisibility = (state: 'visible' | 'hidden') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    setVisibility('hidden')
    expect(fetch).toHaveBeenCalledTimes(1)

    mockAuthResponse({ authenticated: true, username: 'back' })
    act(() => setVisibility('visible'))
    await waitFor(() => expect(result.current.auth?.username).toBe('back'))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the current state when a background refresh fails', async () => {
    mockAuthResponse({ authenticated: true, username: 'frank' })
    const { result } = renderHook(() => useAuthState())
    await waitFor(() => expect(result.current.auth).not.toBeNull())

    ;(fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline'))
    act(() => { window.dispatchEvent(new Event(AUTH_REFRESH_EVENT)) })
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    expect(result.current.auth?.username).toBe('frank')
  })

  it('makes one request when focus and visibilitychange fire together', async () => {
    mockAuthResponse({ authenticated: true })
    const { result } = renderHook(() => useAuthState())
    await waitFor(() => expect(result.current.auth).not.toBeNull())

    mockAuthResponse({ authenticated: true })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    act(() => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    await new Promise(r => setTimeout(r, 20))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('reports a sign-out once per tab, not on every check', async () => {
    sessionStorage.clear()
    mockAuthResponse({ authenticated: false, signed_out: true })
    const { result } = renderHook(() => useAuthState())
    await waitFor(() => expect(result.current.auth?.signed_out).toBe(true))

    mockAuthResponse({ authenticated: false, signed_out: true })
    await act(async () => { await result.current.checkAuth() })
    expect(result.current.auth?.signed_out).toBe(false)
  })
})
