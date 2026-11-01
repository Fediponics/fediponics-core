// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import DomainRdapCacheTab from './DomainRdapCacheTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function stats(overrides: Record<string, unknown> = {}) {
  return {
    total: 10,
    hits: 7,
    misses: 3,
    oldest_at: 1700000000,
    newest_at: 1700100000,
    hit_ttl_days: 90,
    miss_ttl_days: 1,
    max_rows: 5000,
    ...overrides,
  }
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

describe('DomainRdapCacheTab — loading & error', () => {
  it('shows a loading state before stats resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<DomainRdapCacheTab />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('shows an error message when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(null, false)))
    render(<DomainRdapCacheTab />)
    expect(await screen.findByText('Failed to load cache stats')).toBeInTheDocument()
  })
})

describe('DomainRdapCacheTab — stats', () => {
  it('renders total/max, hits, and misses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ total: 10, max_rows: 5000, hits: 7, misses: 3 }))))
    render(<DomainRdapCacheTab />)
    await screen.findByText('Domain RDAP Cache')
    expect(screen.getByText('/ 5000 max')).toBeInTheDocument()
    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === '10 / 5000 max')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
  })

  it('shows "—" for missing oldest/newest dates', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ oldest_at: null, newest_at: null }))))
    render(<DomainRdapCacheTab />)
    await screen.findByText('Domain RDAP Cache')
    expect(screen.getAllByText('—')).toHaveLength(2)
  })

  it('shows the TTL values', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ hit_ttl_days: 90, miss_ttl_days: 1 }))))
    render(<DomainRdapCacheTab />)
    expect(await screen.findByText('90 days')).toBeInTheDocument()
    expect(screen.getByText('1 day')).toBeInTheDocument()
  })
})

describe('DomainRdapCacheTab — purge misses', () => {
  it('disables the purge-misses button when there are no misses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ misses: 0 }))))
    render(<DomainRdapCacheTab />)
    expect(await screen.findByRole('button', { name: 'Purge 0 miss entries' })).toBeDisabled()
  })

  it('purges misses without a confirmation prompt and refetches', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(stats({ misses: 3 })))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse(stats({ misses: 0 })))
    vi.stubGlobal('fetch', fetchMock)
    render(<DomainRdapCacheTab />)

    await userEvent.click(await screen.findByRole('button', { name: 'Purge 3 miss entries' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Purge 0 miss entries' })).toBeInTheDocument())
    const [, purgeCall] = fetchMock.mock.calls
    expect(purgeCall[0]).toBe('/api/app/domain-rdap-cache/purge-misses')
    expect(purgeCall[1].method).toBe('POST')
  })
})

describe('DomainRdapCacheTab — purge all', () => {
  it('disables the purge-all button when total is 0', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ total: 0 }))))
    render(<DomainRdapCacheTab />)
    expect(await screen.findByRole('button', { name: 'Purge all 0 entries' })).toBeDisabled()
  })

  it('does not purge when the confirmation is declined', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(false))
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(stats({ total: 10 })))
    vi.stubGlobal('fetch', fetchMock)
    render(<DomainRdapCacheTab />)

    await userEvent.click(await screen.findByRole('button', { name: 'Purge all 10 entries' }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('purges all entries and refetches when confirmed', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(stats({ total: 10 })))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse(stats({ total: 0 })))
    vi.stubGlobal('fetch', fetchMock)
    render(<DomainRdapCacheTab />)

    await userEvent.click(await screen.findByRole('button', { name: 'Purge all 10 entries' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Purge all 0 entries' })).toBeInTheDocument())
    const [, purgeCall] = fetchMock.mock.calls
    expect(purgeCall[0]).toBe('/api/app/domain-rdap-cache/purge')
    expect(purgeCall[1].method).toBe('POST')
  })
})
