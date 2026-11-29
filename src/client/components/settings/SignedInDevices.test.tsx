// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SignedInDevices from './SignedInDevices.tsx'

afterEach(() => vi.unstubAllGlobals())

const browsers = [
  { id: 'here', current: true, signed_in_at: 1_800_000_000, last_used_at: 1_800_000_000, instances: ['https://a.social'] },
  { id: 'phone', current: false, signed_in_at: 1_800_000_000, last_used_at: 1_800_000_000, instances: ['https://a.social'] },
]

function stubFetch() {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/auth/browsers') return new Response(JSON.stringify({ browsers }), { status: 200 })
    if (init?.method === 'DELETE' || init?.method === 'POST') return new Response(JSON.stringify({ ok: true }), { status: 200 })
    return new Response('{}', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('SignedInDevices', () => {
  it('lists this device and another, with Sign out only for the other', async () => {
    stubFetch()
    render(<SignedInDevices onLogout={vi.fn()} />)
    expect(await screen.findByText('This device')).toBeInTheDocument()
    expect(screen.getByText('Another device')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Sign out' })).toHaveLength(1)
  })

  it('signs out the other device by its id', async () => {
    const fetchMock = stubFetch()
    render(<SignedInDevices onLogout={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(fetchMock).toHaveBeenCalledWith('/auth/browsers/phone', expect.objectContaining({ method: 'DELETE' }))
  })

  it('signs out everywhere after confirming, then re-checks the session', async () => {
    const fetchMock = stubFetch()
    vi.stubGlobal('confirm', () => true)
    const onLogout = vi.fn()
    render(<SignedInDevices onLogout={onLogout} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out everywhere' }))
    const call = fetchMock.mock.calls.find(([url]) => url === '/auth/logout')!
    expect(JSON.parse(call[1]!.body as string)).toEqual({ everywhere: true })
    expect(onLogout).toHaveBeenCalled()
  })

  it('stays usable when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/auth/browsers') return new Response(JSON.stringify({ browsers }), { status: 200 })
      throw new TypeError('NetworkError')
    }))
    render(<SignedInDevices onLogout={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server')
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled()
  })

  it('names the instances where signing out here signs out every device', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ browsers, ephemeral_instances: ['https://a.social'] }), { status: 200 })))
    render(<SignedInDevices onLogout={vi.fn()} />)
    expect(await screen.findByText(/except on a\.social: token storage there is Ephemeral/)).toBeInTheDocument()
  })

  it('shows the error and stays usable when signing out everywhere fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/auth/browsers'
      ? new Response(JSON.stringify({ browsers }), { status: 200 })
      : new Response(JSON.stringify({ error: 'Too many requests' }), { status: 429 })))
    vi.stubGlobal('confirm', () => true)
    const onLogout = vi.fn()
    render(<SignedInDevices onLogout={onLogout} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out everywhere' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests')
    expect(onLogout).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toBeEnabled()
  })
})
