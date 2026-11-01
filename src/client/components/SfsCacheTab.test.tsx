// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SfsCacheTab from './SfsCacheTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function stats(overrides: Record<string, unknown> = {}) {
  return {
    count: 40,
    listed_count: 12,
    not_listed_count: 28,
    oldest_at: 1700000000,
    ttl_days: 14,
    max_rows: 5000,
    ...overrides,
  }
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

describe('SfsCacheTab — loading & error', () => {
  it('shows a loading state before stats resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<SfsCacheTab />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('shows an error message when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(null, false)))
    render(<SfsCacheTab />)
    expect(await screen.findByText('Failed to load cache stats')).toBeInTheDocument()
  })
})

describe('SfsCacheTab — stats', () => {
  it('renders total/max, listed, and not-listed counts, and TTL inputs pre-filled from stats', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ count: 40, max_rows: 5000, listed_count: 12, not_listed_count: 28, ttl_days: 14 }))))
    render(<SfsCacheTab />)
    await screen.findByText('StopForumSpam Cache')
    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === '40 / 5000 max')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('28')).toBeInTheDocument()
    const [ttlInput, maxRowsInput] = screen.getAllByRole('spinbutton')
    expect(ttlInput).toHaveValue(14)
    expect(maxRowsInput).toHaveValue(5000)
  })

  it('shows "—" for a missing oldest date', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ oldest_at: null }))))
    render(<SfsCacheTab />)
    expect(await screen.findByText('—')).toBeInTheDocument()
  })
})

describe('SfsCacheTab — save settings', () => {
  it('saves the entered TTL and max rows, showing a success message', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(stats({ ttl_days: 14, max_rows: 5000 })))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse(stats({ ttl_days: 30, max_rows: 10000 })))
    vi.stubGlobal('fetch', fetchMock)
    render(<SfsCacheTab />)
    await screen.findByText('StopForumSpam Cache')

    const [ttlInput, maxRowsInput] = screen.getAllByRole('spinbutton')
    fireEvent.change(ttlInput, { target: { value: '30' } })
    fireEvent.change(maxRowsInput, { target: { value: '10000' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Saved')).toBeInTheDocument()
    const [, saveCall] = fetchMock.mock.calls
    expect(saveCall[0]).toBe('/api/app/sfs-cache/settings')
    expect(saveCall[1].method).toBe('PUT')
    expect(JSON.parse(saveCall[1].body)).toEqual({ ttl_days: 30, max_rows: 10000 })
  })

  it('shows the server error message when saving fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(stats()))
      .mockResolvedValueOnce(jsonResponse({ error: 'ttl_days must be positive' }, false))
    vi.stubGlobal('fetch', fetchMock)
    render(<SfsCacheTab />)
    await screen.findByText('StopForumSpam Cache')

    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('ttl_days must be positive')).toBeInTheDocument()
  })

  it('picks up settings changed elsewhere when a purge reloads the stats', async () => {
    vi.stubGlobal('confirm', () => true)
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(jsonResponse(stats({ ttl_days: 14 })))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse(stats({ ttl_days: 7, count: 0 }))))
    render(<SfsCacheTab />)
    await screen.findByText('StopForumSpam Cache')

    await userEvent.click(screen.getByRole('button', { name: /Purge all/ }))

    await waitFor(() => expect(screen.getAllByRole('spinbutton')[0]).toHaveValue(7))
  })

  it('keeps a value the admin typed but has not saved when a purge reloads the stats', async () => {
    vi.stubGlobal('confirm', () => true)
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(jsonResponse(stats({ ttl_days: 14, max_rows: 5000 })))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse(stats({ ttl_days: 7, max_rows: 8000, count: 0 }))))
    render(<SfsCacheTab />)
    await screen.findByText('StopForumSpam Cache')
    const [ttlInput, maxRowsInput] = screen.getAllByRole('spinbutton')
    fireEvent.change(ttlInput, { target: { value: '3' } })

    await userEvent.click(screen.getByRole('button', { name: /Purge all/ }))

    await waitFor(() => expect(maxRowsInput).toHaveValue(8000))
    expect(ttlInput).toHaveValue(3)
  })
})

describe('SfsCacheTab — purge', () => {
  it('disables purge when there is nothing cached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(stats({ count: 0 }))))
    render(<SfsCacheTab />)
    expect(await screen.findByRole('button', { name: 'Purge all 0 entries' })).toBeDisabled()
  })

  it('does not purge when the confirmation is declined', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(false))
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(stats({ count: 10 })))
    vi.stubGlobal('fetch', fetchMock)
    render(<SfsCacheTab />)
    await userEvent.click(await screen.findByRole('button', { name: 'Purge all 10 entries' }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('purges and refetches when confirmed', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(stats({ count: 10 })))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse(stats({ count: 0 })))
    vi.stubGlobal('fetch', fetchMock)
    render(<SfsCacheTab />)

    await userEvent.click(await screen.findByRole('button', { name: 'Purge all 10 entries' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Purge all 0 entries' })).toBeInTheDocument())
    const [, purgeCall] = fetchMock.mock.calls
    expect(purgeCall[0]).toBe('/api/app/sfs-cache/purge')
    expect(purgeCall[1].method).toBe('POST')
  })
})
