// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { BADGE_POLL_MS, formatReportsBadge, onOpenReportsChanged, refreshTabBadges, useTabBadges, type TabBadge } from './useTabBadges.ts'

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }))
}

function defaultFetch(url: string) {
  if (url.startsWith('/api/scanner/scan-results/pending-count')) return json({ count: 3 })
  if (url.startsWith('/api/admin/reports')) return json({ data: Array.from({ length: 11 }, (_, i) => ({ id: String(i) })) })
  return json(null, 404)
}

const fetchMock = vi.fn(defaultFetch)

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(defaultFetch)
  vi.stubGlobal('fetch', fetchMock)
  setHidden(false)
})

afterEach(() => vi.unstubAllGlobals())

const labels = (badges: Record<string, TabBadge>) =>
  Object.fromEntries(Object.entries(badges).map(([id, b]) => [id, b.label]))
const reportIds = (n: number) => json({ data: Array.from({ length: n }, (_, i) => ({ id: String(i) })) })
const fetchedUrls = () =>fetchMock.mock.calls.map(c => String(c[0]))
const render = (opts: { enabled?: boolean; reportsEnabled?: boolean } = {}) =>
  renderHook(() => useTabBadges({ enabled: opts.enabled ?? true, reportsEnabled: opts.reportsEnabled ?? true }))

describe('formatReportsBadge', () => {
  it.each([[0, undefined], [1, '1'], [10, '10'], [11, '10+']])('%i → %s', (n, expected) => {
    expect(formatReportsBadge(n)).toBe(expected)
  })
})

describe('useTabBadges', () => {
  it('fetches both counts once on mount and caps reports at 10+', async () => {
    const { result } = render()
    await waitFor(() => expect(labels(result.current)).toEqual({ review_log: '3', reports: '10+' }))
    expect(fetchedUrls()).toEqual(['/api/scanner/scan-results/pending-count', '/api/admin/reports?limit=11'])
  })

  it('skips the reports call when reports are not entitled', async () => {
    const { result } = render({ reportsEnabled: false })
    await waitFor(() => expect(labels(result.current)).toEqual({ review_log: '3' }))
    expect(fetchedUrls().some(u => u.startsWith('/api/admin/reports'))).toBe(false)
  })

  it('makes no calls when disabled', () => {
    const { result } = render({ enabled: false })
    expect(labels(result.current)).toEqual({})
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('shows no badge for zero counts', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.startsWith('/api/admin/reports') ? json({ data: [] }) : json({ count: 0 }))
    const { result } = render()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    // Let the settled fetches flush before asserting the (unchanged) empty state.
    await act(() => Promise.resolve())
    expect(labels(result.current)).toEqual({})
  })

  it('keeps the last known count when a refetch fails', async () => {
    const { result } = render()
    await waitFor(() => expect(labels(result.current)).toEqual({ review_log: '3', reports: '10+' }))
    fetchMock.mockImplementation((url: string) =>
      url.startsWith('/api/admin/reports') ? json({ error: 'rate limited' }, 429) : json({ count: 1 }))
    act(() => refreshTabBadges())
    await waitFor(() => expect(labels(result.current)).toEqual({ review_log: '1', reports: '10+' }))
  })

  it('recounts for the new instance on a switch, never showing the old one\'s count', async () => {
    const { result, rerender } = renderHook(({ instanceUrl }) => useTabBadges({ enabled: true, reportsEnabled: true, instanceUrl }), {
      initialProps: { instanceUrl: 'https://a.social' },
    })
    await waitFor(() => expect(labels(result.current)).toEqual({ review_log: '3', reports: '10+' }))
    const before = fetchMock.mock.calls.length
    // The new instance's reports count fails: it must not inherit a's.
    fetchMock.mockImplementation((url: string) =>
      url.startsWith('/api/admin/reports') ? json({ error: 'rate limited' }, 429) : json({ count: 1 }))

    rerender({ instanceUrl: 'https://b.social' })

    await waitFor(() => expect(labels(result.current)).toEqual({ review_log: '1' }))
    expect(fetchMock.mock.calls.length).toBeGreaterThan(before)
  })

  describe('change signals', () => {
    let listener: ReturnType<typeof vi.fn<() => void>>
    let off: () => void
    beforeEach(() => { listener = vi.fn(); off = onOpenReportsChanged(listener) })
    afterEach(() => off())

    const recount = async (opts?: { quiet?: boolean }) => {
      const before = fetchMock.mock.calls.length
      act(() => refreshTabBadges(opts))
      await waitFor(() => expect(fetchMock.mock.calls.length).toBe(before + 2))
      await act(() => Promise.resolve())
    }

    it('signals and pulses only when a recount differs from the last one', async () => {
      const { result } = render()
      await waitFor(() => expect(result.current.reports?.label).toBe('10+'))
      expect(result.current.reports.pulse).toBe(0)
      await recount()
      expect(listener).not.toHaveBeenCalled()
      expect(result.current.reports.pulse).toBe(0)

      fetchMock.mockImplementation((url: string) =>
        url.startsWith('/api/admin/reports') ? json({ data: [{ id: '1' }] }) : json({ count: 3 }))
      await recount()
      expect(result.current.reports).toEqual({ label: '1', pulse: 1 })
      expect(result.current.review_log.pulse).toBe(0)
      expect(listener).toHaveBeenCalledTimes(1)
    })

    it('notices a new report past the cap, where the badge stays 10+', async () => {
      fetchMock.mockImplementation((url: string) =>
        url.startsWith('/api/admin/reports') ? reportIds(11) : json({ count: 3 }))
      const { result } = render()
      await waitFor(() => expect(result.current.reports?.label).toBe('10+'))
      fetchMock.mockImplementation((url: string) =>
        url.startsWith('/api/admin/reports')
          ? json({ data: [{ id: 'new' }, ...Array.from({ length: 10 }, (_, i) => ({ id: String(i) }))] })
          : json({ count: 3 }))
      await recount()
      expect(result.current.reports).toEqual({ label: '10+', pulse: 1 })
      expect(listener).toHaveBeenCalledTimes(1)
    })

    it('notices a swap that leaves the count unchanged', async () => {
      fetchMock.mockImplementation((url: string) =>
        url.startsWith('/api/admin/reports') ? json({ data: [{ id: 'a' }, { id: 'b' }] }) : json({ count: 3 }))
      const { result } = render()
      await waitFor(() => expect(result.current.reports?.label).toBe('2'))
      fetchMock.mockImplementation((url: string) =>
        url.startsWith('/api/admin/reports') ? json({ data: [{ id: 'c' }, { id: 'b' }] }) : json({ count: 3 }))
      await recount()
      expect(listener).toHaveBeenCalledTimes(1)
    })

    it('a quiet refresh still pulses the badge but sends no signal', async () => {
      const { result } = render()
      await waitFor(() => expect(result.current.reports?.label).toBe('10+'))
      fetchMock.mockImplementation((url: string) =>
        url.startsWith('/api/admin/reports') ? reportIds(2) : json({ count: 3 }))
      await recount({ quiet: true })
      expect(result.current.reports).toEqual({ label: '2', pulse: 1 })
      expect(listener).not.toHaveBeenCalled()
    })
  })

  it('refetches when refreshTabBadges() is called', async () => {
    render()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    act(() => refreshTabBadges())
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4))
  })

  it('refetches when the page becomes visible again', async () => {
    render()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4))
  })

  it('polls while visible and skips polls while hidden', async () => {
    vi.useFakeTimers()
    try {
      render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      await act(() => vi.advanceTimersByTimeAsync(BADGE_POLL_MS))
      expect(fetchMock).toHaveBeenCalledTimes(4)
      setHidden(true)
      await act(() => vi.advanceTimersByTimeAsync(BADGE_POLL_MS))
      expect(fetchMock).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })
})
