// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import IpqsCacheTab from './IpqsCacheTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function stats(overrides: Record<string, unknown> = {}) {
  return {
    email_count: 40,
    ip_count: 60,
    email_oldest_at: 1700000000,
    ip_oldest_at: 1700100000,
    ttl_days: 30,
    max_rows_per_type: 10000,
    instances: [],
    ...overrides,
  }
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

describe('IpqsCacheTab — loading & error', () => {
  it('shows a loading state before stats resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<IpqsCacheTab />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('shows an error message when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(null, false)))
    render(<IpqsCacheTab />)
    expect(await screen.findByText('Failed to load cache stats')).toBeInTheDocument()
  })
})

describe('IpqsCacheTab — stats', () => {
  it('renders total cached and TTL inputs pre-filled from stats', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ email_count: 40, ip_count: 60, ttl_days: 30, max_rows_per_type: 10000 }))))
    render(<IpqsCacheTab />)
    await screen.findByText('IPQualityScore Cache')
    expect(screen.getByText('100')).toBeInTheDocument()
    const [ttlInput, maxRowsInput] = screen.getAllByRole('spinbutton')
    expect(ttlInput).toHaveValue(30)
    expect(maxRowsInput).toHaveValue(10000)
  })

  it('shows the per-instance breakdown when present', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({
      instances: [{ instance_url: 'https://mastodon.example.com', count: 25 }, { instance_url: 'unknown', count: 3 }],
    }))))
    render(<IpqsCacheTab />)
    expect(await screen.findByText('Entries by instance')).toBeInTheDocument()
    expect(screen.getByText('mastodon.example.com')).toBeInTheDocument()
    expect(screen.getByText('25')).toBeInTheDocument()
    expect(screen.getByText('unknown')).toBeInTheDocument()
  })

  it('hides the per-instance breakdown when empty', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ instances: [] }))))
    render(<IpqsCacheTab />)
    await screen.findByText('IPQualityScore Cache')
    expect(screen.queryByText('Entries by instance')).not.toBeInTheDocument()
  })
})

describe('IpqsCacheTab — save settings', () => {
  it('saves the entered TTL and max rows, showing a success message', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(stats({ ttl_days: 30, max_rows_per_type: 10000 })))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse(stats({ ttl_days: 60, max_rows_per_type: 20000 })))
    vi.stubGlobal('fetch', fetchMock)
    render(<IpqsCacheTab />)
    await screen.findByText('IPQualityScore Cache')

    const [ttlInput, maxRowsInput] = screen.getAllByRole('spinbutton')
    fireEvent.change(ttlInput, { target: { value: '60' } })
    fireEvent.change(maxRowsInput, { target: { value: '20000' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Saved')).toBeInTheDocument()
    const [, saveCall] = fetchMock.mock.calls
    expect(saveCall[0]).toBe('/api/app/ipqs-cache/settings')
    expect(saveCall[1].method).toBe('PUT')
    expect(JSON.parse(saveCall[1].body)).toEqual({ ttl_days: 60, max_rows_per_type: 20000 })
  })

  it('shows the server error message when saving fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(stats()))
      .mockResolvedValueOnce(jsonResponse({ error: 'ttl_days must be positive' }, false))
    vi.stubGlobal('fetch', fetchMock)
    render(<IpqsCacheTab />)
    await screen.findByText('IPQualityScore Cache')

    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('ttl_days must be positive')).toBeInTheDocument()
  })
})

describe('IpqsCacheTab — purge', () => {
  it('disables purge when there is nothing cached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ email_count: 0, ip_count: 0 }))))
    render(<IpqsCacheTab />)
    expect(await screen.findByRole('button', { name: 'Purge all 0 entries' })).toBeDisabled()
  })

  it('does not purge when the confirmation is declined', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(false))
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(stats({ email_count: 10, ip_count: 0 })))
    vi.stubGlobal('fetch', fetchMock)
    render(<IpqsCacheTab />)
    await userEvent.click(await screen.findByRole('button', { name: 'Purge all 10 entries' }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('purges and refetches when confirmed', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(stats({ email_count: 10, ip_count: 0 })))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse(stats({ email_count: 0, ip_count: 0 })))
    vi.stubGlobal('fetch', fetchMock)
    render(<IpqsCacheTab />)

    await userEvent.click(await screen.findByRole('button', { name: 'Purge all 10 entries' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Purge all 0 entries' })).toBeInTheDocument())
    const [, purgeCall] = fetchMock.mock.calls
    expect(purgeCall[0]).toBe('/api/app/ipqs-cache/purge')
    expect(purgeCall[1].method).toBe('POST')
  })
})
