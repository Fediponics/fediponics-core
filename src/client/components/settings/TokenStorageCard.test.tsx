// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import TokenStorageCard from './TokenStorageCard.tsx'

afterEach(() => vi.unstubAllGlobals())

function stubApi(storage: { ephemeral: boolean; can_change: boolean }) {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = init?.method === 'PUT' ? { ...storage, ...JSON.parse(String(init.body)), orphan_token_count: 0 } : { ...storage, orphan_token_count: 0 }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const renderCard = () => render(<MemoryRouter><TokenStorageCard /></MemoryRouter>)
const puts = (fetchMock: ReturnType<typeof stubApi>) => fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')

describe('TokenStorageCard', () => {
  it('explains what each mode means for every tool', async () => {
    stubApi({ ephemeral: false, can_change: true })
    renderCard()
    expect(await screen.findByText('Stored token (default)')).toBeInTheDocument()
    expect(screen.getByText('Bot scanner: manual and API scans only.')).toBeInTheDocument()
    expect(screen.getByText('Timeline scan: runs only while its account is signed in.')).toBeInTheDocument()
    expect(screen.getByText(/Welcome posts: sent when the API is called, from the caller/)).toBeInTheDocument()
  })

  it('asks before switching to Ephemeral, and saves only on confirmation', async () => {
    const fetchMock = stubApi({ ephemeral: false, can_change: true })
    renderCard()
    await userEvent.click(await screen.findByRole('radio', { name: /Ephemeral/ }))
    expect(screen.getByRole('alert')).toHaveTextContent(/turns off the bot scanner/)
    expect(puts(fetchMock)).toHaveLength(0)

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: /Ephemeral/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Ephemeral' }))
    await waitFor(() => expect(puts(fetchMock)).toHaveLength(1))
    expect(JSON.parse(String(puts(fetchMock)[0][1]!.body))).toEqual({ ephemeral: true })
    expect(screen.getByRole('radio', { name: /Ephemeral/ })).toBeChecked()
  })

  it('shows only the Ephemeral radio as checked while confirming, and picking Stored cancels', async () => {
    stubApi({ ephemeral: false, can_change: true })
    renderCard()
    await userEvent.click(await screen.findByRole('radio', { name: /Ephemeral/ }))
    expect(screen.getByRole('radio', { name: /Stored token/ })).not.toBeChecked()
    await userEvent.click(screen.getByRole('radio', { name: /Stored token/ }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('radio', { name: /Stored token/ })).toBeChecked()
  })

  it('shows leftover tokens in Ephemeral mode and removes them', async () => {
    let count = 2
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/scanner/clear-orphan-tokens' && init?.method === 'POST') count = 0
      return new Response(JSON.stringify({ ephemeral: true, can_change: true, orphan_token_count: count }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    renderCard()
    expect(await screen.findByTestId('orphan-tokens')).toHaveTextContent('2 stored tokens are left')
    await userEvent.click(screen.getByRole('button', { name: 'Remove stored tokens' }))
    await waitFor(() => expect(screen.queryByTestId('orphan-tokens')).toBeNull())
  })

  it('says so when removing stored tokens fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/scanner/clear-orphan-tokens'
      ? new Response(JSON.stringify({ error: 'Subscription required' }), { status: 402, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify({ ephemeral: true, can_change: true, orphan_token_count: 2 }), { status: 200, headers: { 'content-type': 'application/json' } })))
    renderCard()
    await userEvent.click(await screen.findByRole('button', { name: 'Remove stored tokens' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Subscription required')
  })

  it("doesn't let a non-administrator remove stored tokens", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ephemeral: true, can_change: false, orphan_token_count: 2 }), { status: 200, headers: { 'content-type': 'application/json' } })))
    renderCard()
    expect(await screen.findByRole('button', { name: 'Remove stored tokens' })).toBeDisabled()
  })

  it("doesn't get stuck when saving fails offline", async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify({ ephemeral: false, can_change: true, orphan_token_count: 0 }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    renderCard()
    await userEvent.click(await screen.findByRole('radio', { name: /Ephemeral/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Ephemeral' }))
    expect(await screen.findByText('Could not change token storage.')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Ephemeral/ })).toBeEnabled()
    expect(screen.getByRole('radio', { name: /Stored token/ })).toBeChecked()
  })

  it('switches back to stored tokens without asking', async () => {
    const fetchMock = stubApi({ ephemeral: true, can_change: true })
    renderCard()
    await userEvent.click(await screen.findByRole('radio', { name: /Stored token/ }))
    await waitFor(() => expect(puts(fetchMock)).toHaveLength(1))
    expect(JSON.parse(String(puts(fetchMock)[0][1]!.body))).toEqual({ ephemeral: false })
  })

  it('is read-only for anyone but an instance administrator', async () => {
    stubApi({ ephemeral: false, can_change: false })
    renderCard()
    expect(await screen.findByText('Only an administrator of this instance can change this.')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Ephemeral/ })).toBeDisabled()
  })
})
