// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ScannerStatsTab from './ScannerStatsTab.tsx'
import type { ScannerStats, ScannerStatsPeriod, ScannerStatsHistoryRow } from './scanner/types.ts'

afterEach(() => vi.unstubAllGlobals())

function period(overrides: Partial<ScannerStatsPeriod> = {}): ScannerStatsPeriod {
  return {
    runs: 0, checked: 0, actioned: 0, silenced: 0, frozen: 0, suspended: 0, rejected: 0, approved: 0,
    ipqs_api_calls: 0, ipqs_cache_hits: 0, ...overrides,
  }
}

function stats(overrides: Partial<Record<keyof ScannerStats, ScannerStatsPeriod>> = {}): ScannerStats {
  return { today: period(), week: period(), month: period(), year: period(), total: period(), ...overrides }
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string) => {
    if (handlers[url]) return handlers[url]()
    if (url === '/api/scanner/stats') return jsonResponse(stats())
    if (url === '/api/scanner/stats/history?groupBy=month') return jsonResponse([])
    if (url.startsWith('/api/scanner/stats/daily')) return jsonResponse([])
    if (url.startsWith('/api/scanner/stats/monthly')) return jsonResponse([])
    if (url.startsWith('/api/scanner/stats/action-counts')) return jsonResponse({ counts: [], debug: { total_actioned: 0, has_signals: 0 } })
    return jsonResponse({}, false)
  })
}

describe('ScannerStatsTab — loading', () => {
  it('shows a loading state before stats resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<ScannerStatsTab />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })
})

describe('ScannerStatsTab — summary table', () => {
  it('renders totals for each period', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/scanner/stats': () => jsonResponse(stats({ total: period({ runs: 12, checked: 480, actioned: 9, suspended: 3 }) })),
    }))
    render(<ScannerStatsTab />)
    expect(await screen.findByText('Scanner Statistics')).toBeInTheDocument()
    await screen.findByText('No data yet.')
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('480')).toBeInTheDocument()
  })
})

describe('ScannerStatsTab — history', () => {
  it('shows an empty state when there is no history', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<ScannerStatsTab />)
    expect(await screen.findByText(/No history yet/)).toBeInTheDocument()
    await screen.findByText('No data yet.')
  })

  it('renders history rows most-recent first', async () => {
    const rows: ScannerStatsHistoryRow[] = [
      { period: '2024-01', ...period({ runs: 1 }) },
      { period: '2024-02', ...period({ runs: 2 }) },
    ]
    vi.stubGlobal('fetch', defaultFetch({ '/api/scanner/stats/history?groupBy=month': () => jsonResponse(rows) }))
    render(<ScannerStatsTab />)
    await screen.findByText('Scanner Statistics')
    await screen.findByText('No data yet.')
    const periodCells = screen.getAllByText(/Jan 2024|Feb 2024/)
    expect(periodCells[0]).toHaveTextContent('Feb 2024')
    expect(periodCells[1]).toHaveTextContent('Jan 2024')
  })
})

describe('ScannerStatsTab — charts', () => {
  it('shows an empty message for a past month with no daily data', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<ScannerStatsTab />)
    await screen.findByText('Scanner Statistics')
    await screen.findByText('No data yet.')

    await userEvent.click(screen.getAllByLabelText('Previous month')[1])
    expect(await screen.findAllByText('No data for this month.')).toHaveLength(2)
  })

  it('switches the actions chart between daily and monthly', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<ScannerStatsTab />)
    await screen.findByText('Scanner Statistics')
    await screen.findByText('No data yet.')

    await userEvent.click(screen.getByText('monthly'))
    expect(screen.getByText('monthly')).toHaveClass('bg-gray-100')
  })

  it('starts with approvals hidden, so they never stack on the moderation actions, and can show them', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<ScannerStatsTab />)
    await screen.findByText('No data yet.')
    const approved = screen.getByRole('button', { name: 'Approved' })
    expect(approved).toHaveClass('text-gray-400')
    expect(screen.getByRole('button', { name: 'Rejected' })).toHaveClass('text-gray-700')
    await userEvent.click(approved)
    expect(screen.getByRole('button', { name: 'Approved' })).toHaveClass('text-gray-700')
  })

  it('toggles a visible action series via the shared chart controls', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<ScannerStatsTab />)
    await screen.findByText('Scanner Statistics')
    await screen.findByText('No data yet.')

    await userEvent.click(screen.getByText('Frozen'))
    // Toggling off leaves the button present but visually inactive; no crash is the main guard here.
    expect(screen.getByText('Frozen')).toBeInTheDocument()
  })

  it('steps the daily month navigator and refetches the previous month', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    render(<ScannerStatsTab />)
    await screen.findByText('Scanner Statistics')
    await screen.findByText('No data yet.')

    const now = new Date()
    const prevMonth = ((now.getMonth() + 1 - 2 + 12) % 12) + 1
    const callsBefore = fetchMock.mock.calls.length

    await userEvent.click(screen.getAllByLabelText('Previous month')[1])
    await waitFor(() => {
      const newCalls = fetchMock.mock.calls.slice(callsBefore)
      expect(newCalls.some(([url]) => typeof url === 'string' && url.startsWith('/api/scanner/stats/daily') && url.includes(`month=${prevMonth}`))).toBe(true)
    })
  })
})
