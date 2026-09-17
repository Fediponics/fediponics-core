// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useAuthState } from './useAuthState.ts'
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
})
