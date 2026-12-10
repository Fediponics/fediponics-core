// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AppStatsTab from './AppStatsTab.tsx'

// AppStatsTab fires fetches from effects that can settle after a test's
// assertions. If afterEach restored the real fetch, a late relative-URL
// fetch would throw "Invalid URL" as an unhandled rejection, poisoning
// whichever shard it lands in. Keep a stub installed for the whole file,
// unstubbing only once after all tests.
beforeEach(() => vi.stubGlobal('fetch', defaultFetch()))
afterAll(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function period(overrides: Record<string, unknown> = {}) {
  return {
    runs: 0, checked: 0, actioned: 0, silenced: 0, frozen: 0, suspended: 0, rejected: 0, approved: 0,
    ipqs_api_calls: 0, ipqs_cache_hits: 0, ...overrides,
  }
}

function stats(overrides: Record<string, unknown> = {}) {
  return {
    today: period(), week: period(), month: period(), year: period(),
    total: period({ runs: 42, checked: 900, actioned: 12, silenced: 5, frozen: 4, suspended: 3 }),
    ...overrides,
  }
}

function reasonCounts() {
  return { counts: [], debug: { total_actioned: 0, has_signals: 0 } }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string) => {
    for (const [prefix, handler] of Object.entries(handlers)) {
      if (url.startsWith(prefix)) return handler()
    }
    if (url.startsWith('/api/app/instances')) return jsonResponse({ instances: [] })
    if (url.startsWith('/api/app/scanner/stats/history')) return jsonResponse([])
    if (url.startsWith('/api/app/scanner/stats/daily')) return jsonResponse([])
    if (url.startsWith('/api/app/scanner/stats/monthly')) return jsonResponse([])
    if (url.startsWith('/api/app/scanner/stats/action-counts')) return jsonResponse(reasonCounts())
    if (url.startsWith('/api/app/scanner/stats')) return jsonResponse(stats())
    return jsonResponse({}, false)
  })
}

describe('AppStatsTab — loading', () => {
  it('shows a loading state before stats resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<AppStatsTab />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })
})

describe('AppStatsTab — summary table', () => {
  it('renders totals from the stats summary', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<AppStatsTab />)
    expect(await screen.findByText('Summary')).toBeInTheDocument()
    expect(screen.getByText('Runs')).toBeInTheDocument()
    expect(screen.getByText('42')).toBeInTheDocument()
    expect(screen.getByText('900')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
  })
})

describe('AppStatsTab — instance filter', () => {
  it('searches instances by what is typed and refetches stats scoped to the picked one', async () => {
    const fetchMock = defaultFetch({
      '/api/app/instances': () => jsonResponse({ instances: [{ instance_id: '1', instance_url: 'https://mastodon.example' }] }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppStatsTab />)
    await screen.findByText('Summary')

    // No full list up front: only matches for what's typed are fetched.
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/app/instances'))).toBe(false)
    await userEvent.type(screen.getByLabelText('Filter by instance'), 'mast')
    await waitFor(() => expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain('/api/app/instances?search=mast&limit=20'))
    await userEvent.click(await screen.findByRole('option', { name: 'mastodon.example' }))
    expect(await screen.findByText(/Showing stats for/)).toBeInTheDocument()
    expect(screen.getAllByText('mastodon.example').length).toBeGreaterThan(0)
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => typeof url === 'string' && url.startsWith('/api/app/scanner/stats?') && url.includes('instance_id=1'))
      expect(call).toBeDefined()
    })

    await userEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.queryByText(/Showing stats for/)).not.toBeInTheDocument()
  })
})

describe('AppStatsTab — actions chart', () => {
  it('toggles between daily and monthly views', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<AppStatsTab />)
    await screen.findByText('Actions')

    await userEvent.click(screen.getByRole('button', { name: 'monthly' }))
    expect(screen.getByRole('button', { name: 'monthly' })).toHaveClass('bg-gray-100')
  })

  it('starts with approvals hidden, so they never stack on the moderation actions, and can show them', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<AppStatsTab />)
    await screen.findByText('Actions')
    const approved = screen.getByRole('button', { name: 'Approved' })
    expect(approved).toHaveClass('text-gray-400')
    expect(screen.getByRole('button', { name: 'Rejected' })).toHaveClass('text-gray-700')
    await userEvent.click(approved)
    expect(screen.getByRole('button', { name: 'Approved' })).toHaveClass('text-gray-700')
  })

  it('shows a no-data message for a past month with no recorded data', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<AppStatsTab />)
    await screen.findByText('Actions')

    // index 0 is SignalBreakdownPanel's own month nav; index 1 is the Actions/Daily-checks one
    await userEvent.click(screen.getAllByRole('button', { name: 'Previous month' })[1])
    await waitFor(() => {
      expect(screen.getAllByText('No data for this month.')).toHaveLength(2)
    })
  })

  it('steps the daily month backward and refetches', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    render(<AppStatsTab />)
    await screen.findByText('Actions')

    // index 0 is SignalBreakdownPanel's own month nav; index 1 is the Actions/Daily-checks one
    await userEvent.click(screen.getAllByRole('button', { name: 'Previous month' })[1])
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => typeof url === 'string' && url.startsWith('/api/app/scanner/stats/daily'))
      expect(call).toBeDefined()
    })
  })
})

describe('AppStatsTab — history table', () => {
  it('shows a placeholder message when there is no history yet', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<AppStatsTab />)
    expect(await screen.findByText('No history yet — data accumulates as the scanner runs.')).toBeInTheDocument()
  })

  it('renders history rows once loaded', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/app/scanner/stats/history': () => jsonResponse([
        { period: '2024-05', ...period({ runs: 10, checked: 100, actioned: 2, silenced: 1, frozen: 1, suspended: 0 }) },
      ]),
    }))
    render(<AppStatsTab />)
    await screen.findByText('History')
    expect(await screen.findByText('May 2024')).toBeInTheDocument()
    expect(screen.getByText('10')).toBeInTheDocument()
    expect(screen.getByText('100')).toBeInTheDocument()
  })
})
