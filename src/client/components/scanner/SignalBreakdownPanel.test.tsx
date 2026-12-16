// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import SignalBreakdownPanel from './SignalBreakdownPanel.tsx'
import { registerScannerExtraSection } from '../../lib/scannerExtraSections.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body }
}

function counts(overrides: Partial<{
  counts: { reason: string; count: number; points?: number }[]
  debug: { total_actioned: number; has_signals: number }
}> = {}) {
  return {
    counts: [{ reason: 'Known bot pattern', count: 8, points: 8 }, { reason: 'Suspicious bio', count: 2, points: 30 }],
    debug: { total_actioned: 10, has_signals: 10 },
    ...overrides,
  }
}

describe('SignalBreakdownPanel', () => {
  it('shows a loading state before data resolves', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<SignalBreakdownPanel endpoint="/api/app/signals" />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('renders reasons with their percentage of actioned accounts', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(counts())))
    render(<SignalBreakdownPanel endpoint="/api/app/signals" />)
    expect(await screen.findByText('Known bot pattern')).toBeInTheDocument()
    expect(screen.getByText('80.00%')).toBeInTheDocument()
    expect(screen.getByText('Suspicious bio')).toBeInTheDocument()
    expect(screen.getByText('20.00%')).toBeInTheDocument()
    expect(screen.getByText('% of 10 actioned accounts')).toBeInTheDocument()
  })

  it('colors signals owned by a registered extra section gold', async () => {
    registerScannerExtraSection(() => null, {
      title: 'Cross Instance',
      signals: [{ label: 'Bio text reused', desc: '', signalKey: 'crossBio' }],
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(counts({
      counts: [{ reason: 'Bio text reused across instances', count: 8 }, { reason: 'Suspicious bio', count: 2 }],
    }))))
    render(<SignalBreakdownPanel endpoint="/api/app/signals" />)
    expect(await screen.findByText('Bio text reused across instances')).toHaveClass('text-amber-600')
    expect(screen.getByText('Suspicious bio')).not.toHaveClass('text-amber-600')
  })

  it('links known signals to their check on the scanner page when given a scannerPath', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(counts({
      counts: [{ reason: 'Empty bio', count: 8 }, { reason: 'Some legacy reason', count: 2 }],
    }))))
    render(<MemoryRouter><SignalBreakdownPanel endpoint="/api/app/signals" scannerPath="/example.social/bot_scanner" /></MemoryRouter>)
    const link = await screen.findByRole('link', { name: /Empty bio/ })
    expect(link).toHaveAttribute('href', '/example.social/bot_scanner?signal=emptyBio')
    expect(screen.getAllByRole('link')).toHaveLength(1)
  })

  it('renders no links without a scannerPath', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(counts({ counts: [{ reason: 'Empty bio', count: 8 }] }))))
    render(<SignalBreakdownPanel endpoint="/api/app/signals" />)
    await screen.findByText('Empty bio')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('shows a debug line when there is no data yet', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(counts({ counts: [], debug: { total_actioned: 0, has_signals: 0 } }))))
    render(<SignalBreakdownPanel endpoint="/api/app/signals" />)
    expect(await screen.findByText('No data yet.')).toBeInTheDocument()
    expect(screen.getByText('debug: 0 actioned, 0 with signals')).toBeInTheDocument()
  })

  it('includes instance_id in the query string when provided', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(counts()))
    vi.stubGlobal('fetch', fetchMock)
    render(<SignalBreakdownPanel endpoint="/api/app/signals" instanceId={'42'} />)
    await screen.findByText('Known bot pattern')
    const [url] = fetchMock.mock.calls[0]
    expect(url).toContain('instance_id=42')
  })

  it('refetches with year-only params when switching to the Year view', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(counts()))
    vi.stubGlobal('fetch', fetchMock)
    render(<SignalBreakdownPanel endpoint="/api/app/signals" />)
    await screen.findByText('Known bot pattern')

    await userEvent.click(screen.getByText('year'))
    await waitFor(() => {
      const calls = fetchMock.mock.calls
      const lastCall = calls[calls.length - 1][0] as string
      expect(lastCall).toContain('year=')
      expect(lastCall).not.toContain('month=')
    })
  })

  it('refetches ranked by points and shows each signal\'s points beside its percentage', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(counts()))
    vi.stubGlobal('fetch', fetchMock)
    render(<SignalBreakdownPanel endpoint="/api/app/signals" />)
    await screen.findByText('Known bot pattern')
    expect(fetchMock.mock.calls[0][0]).not.toContain('sort=')
    expect(screen.queryByText('30 pts')).toBeNull()

    fetchMock.mockResolvedValue(jsonResponse(counts({
      counts: [{ reason: 'Suspicious bio', count: 2, points: 30 }, { reason: 'Known bot pattern', count: 8, points: 8 }],
    })))
    await userEvent.click(screen.getByRole('button', { name: 'Points' }))
    expect(await screen.findByText('30 pts')).toBeInTheDocument()
    expect(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0]).toContain('sort=points')
    expect(screen.getByText('20.00%')).toBeInTheDocument()
    expect(screen.getByText(/Ranked by total points added/)).toBeInTheDocument()
  })

  it('keeps showing the frequency ranking until the points ranking arrives', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(counts()))
    vi.stubGlobal('fetch', fetchMock)
    render(<SignalBreakdownPanel endpoint="/api/app/signals" />)
    await screen.findByText('Known bot pattern')

    fetchMock.mockReturnValue(new Promise(() => {}))
    await userEvent.click(screen.getByRole('button', { name: 'Points' }))
    expect(screen.getByRole('button', { name: 'Points' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText(/pts$/)).toBeNull()
    expect(screen.queryByText(/Ranked by total points added/)).toBeNull()
  })

  it('reads a row without points as 0 points', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(counts({ counts: [{ reason: 'Empty bio', count: 8 }] })))
    vi.stubGlobal('fetch', fetchMock)
    render(<SignalBreakdownPanel endpoint="/api/app/signals" />)
    await screen.findByText('Empty bio')
    await userEvent.click(screen.getByRole('button', { name: 'Points' }))
    expect(await screen.findByText('0 pts')).toBeInTheDocument()
  })
})
