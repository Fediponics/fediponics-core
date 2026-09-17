// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import OnboardingActivityTab from './OnboardingActivityTab.tsx'

// Freeze the clock so the component's Date.now() matches the test's,
// or the few-millisecond gap can cross a boundary and flake duration
// formatting (an exact-2-days "Next in 2d" rendering as "1d").
const FROZEN_NOW_MS = Date.UTC(2026, 0, 15, 12, 0, 0)
beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(FROZEN_NOW_MS) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

interface QueueEntry {
  id: number
  account_id: string
  account_username: string
  account_created_at: number
  discovered_via: 'webhook' | 'reconciliation'
  total_posts: number
  sent_count: number
  status: 'no_posts' | 'done' | 'due' | 'waiting'
  next_due_at: number | null
  last_skip_reason: string | null
}

interface SendEntry {
  id: number
  account_id: string
  account_username: string | null
  status_id: string
  posted_at: number
  status_url: string | null
  delay_minutes: number | null
  condition_match: 'all' | 'any' | null
  conditions: { field: string; operator: string; value: number }[]
  target_locale: string | null
  excluded_locales: string[]
}

function queueEntry(overrides: Partial<QueueEntry> = {}): QueueEntry {
  return {
    id: 1, account_id: 'acct-1', account_username: 'alice',
    account_created_at: 1_700_000_000, discovered_via: 'webhook',
    total_posts: 0, sent_count: 0, status: 'no_posts', next_due_at: null,
    last_skip_reason: null,
    ...overrides,
  }
}

function sendEntry(overrides: Partial<SendEntry> = {}): SendEntry {
  return {
    id: 1, account_id: 'acct-1', account_username: 'alice',
    status_id: 'status-1', posted_at: 1_700_000_000, status_url: 'https://mastodon.example/@bot/status-1',
    delay_minutes: 0, condition_match: 'all', conditions: [], target_locale: null, excluded_locales: [],
    ...overrides,
  }
}

function mockEndpoints(opts: {
  queue?: { entries: QueueEntry[]; total?: number; ok?: boolean }
  sends?: { entries: SendEntry[]; total: number; ok?: boolean }
} = {}) {
  const queue = opts.queue ?? { entries: [] }
  const sends = opts.sends ?? { entries: [], total: 0 }
  const fetchMock = vi.fn((url: string) => {
    if (url.includes('/api/onboarding/queue')) {
      return Promise.resolve({
        ok: queue.ok ?? true, statusText: 'error',
        json: async () => ({ entries: queue.entries, total: queue.total ?? queue.entries.length }),
      })
    }
    return Promise.resolve({ ok: sends.ok ?? true, statusText: 'error', json: async () => ({ entries: sends.entries, total: sends.total }) })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('OnboardingActivityTab — loading, error, empty', () => {
  it('shows loading states before either request resolves', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<OnboardingActivityTab />)
    expect(screen.getAllByText('Loading…')).toHaveLength(2)
  })

  it('shows an error message when the queue request fails', async () => {
    mockEndpoints({ queue: { entries: [], ok: false } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('error')).toBeInTheDocument()
  })

  it('shows an error message when the sends request fails', async () => {
    mockEndpoints({ sends: { entries: [], total: 0, ok: false } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('error')).toBeInTheDocument()
  })

  it('shows empty states for both sections when nothing has happened yet', async () => {
    mockEndpoints()
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('No signups discovered yet.')).toBeInTheDocument()
    expect(screen.getByText('No onboarding posts have been sent yet.')).toBeInTheDocument()
  })
})

describe('OnboardingActivityTab — pending queue', () => {
  it('renders a queued account with its discovery method', async () => {
    mockEndpoints({ queue: { entries: [queueEntry({ account_username: 'alice', discovered_via: 'webhook' })] } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('@alice')).toBeInTheDocument()
    expect(screen.getByText('webhook')).toBeInTheDocument()
  })

  it('renders a reconciliation-discovered account', async () => {
    mockEndpoints({ queue: { entries: [queueEntry({ account_username: 'bob', discovered_via: 'reconciliation' })] } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('@bob')).toBeInTheDocument()
    expect(screen.getByText('reconciliation')).toBeInTheDocument()
  })

  it('falls back to the account id when no username is present', async () => {
    mockEndpoints({ queue: { entries: [queueEntry({ account_username: '', account_id: 'acct-42' })] } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('@acct-42')).toBeInTheDocument()
  })

  it('shows "No posts configured" when the instance has no enabled posts', async () => {
    mockEndpoints({ queue: { entries: [queueEntry({ status: 'no_posts', total_posts: 0, sent_count: 0 })] } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('No posts configured')).toBeInTheDocument()
  })

  it('shows "All sent" with the progress count once everything has gone out', async () => {
    mockEndpoints({ queue: { entries: [queueEntry({ status: 'done', total_posts: 3, sent_count: 3 })] } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('✓ All sent (3/3)')).toBeInTheDocument()
  })

  it('shows "Overdue" for a due-but-unsent post', async () => {
    const now = Math.floor(Date.now() / 1000)
    mockEndpoints({ queue: { entries: [queueEntry({ status: 'due', total_posts: 2, sent_count: 0, next_due_at: now - 3600 })] } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText(/⏳ Overdue by 1h \(0\/2\)/)).toBeInTheDocument()
  })

  it('shows "Next in" with the time remaining for a waiting post', async () => {
    const now = Math.floor(Date.now() / 1000)
    mockEndpoints({ queue: { entries: [queueEntry({ status: 'waiting', total_posts: 1, sent_count: 0, next_due_at: now + 2 * 86400 })] } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('Next in 2d (0/1)')).toBeInTheDocument()
  })

  it('shows the skip reason when the tick withheld a post', async () => {
    mockEndpoints({ queue: { entries: [queueEntry({ status: 'due', total_posts: 1, sent_count: 0, last_skip_reason: 'Waiting: the account has not confirmed its email yet.' })] } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText(/has not confirmed its email/)).toBeInTheDocument()
  })

  it('onboards an account now via the onboard-now endpoint', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/onboard-now')) {
        return Promise.resolve({ ok: true, json: async () => ({ ok: true, sent: 1 }) })
      }
      if (url.includes('/api/onboarding/queue')) {
        return Promise.resolve({ ok: true, json: async () => ({ entries: [queueEntry({ id: 7, account_username: 'alice', status: 'due', total_posts: 1 })], total: 1 }) })
      }
      return Promise.resolve({ ok: true, json: async () => ({ entries: [], total: 0 }) })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<OnboardingActivityTab />)
    await screen.findByText('@alice')
    await userEvent.click(screen.getByRole('button', { name: 'Onboard now' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/onboarding/queue/7/onboard-now'),
      expect.objectContaining({ method: 'POST' }),
    ))
  })

  it('removes a signup from the list after confirming', async () => {
    let entries = [queueEntry({ id: 5, account_username: 'alice' })]
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        entries = []
        return Promise.resolve({ ok: true, json: async () => ({ ok: true }) })
      }
      if (url.includes('/api/onboarding/queue')) {
        return Promise.resolve({ ok: true, json: async () => ({ entries, total: entries.length }) })
      }
      return Promise.resolve({ ok: true, json: async () => ({ entries: [], total: 0 }) })
    }))

    render(<OnboardingActivityTab />)
    expect(await screen.findByText('@alice')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.queryByText('@alice')).not.toBeInTheDocument())
  })

  it('does not call the API when the removal confirm is dismissed', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(false))
    const fetchMock = mockEndpoints({ queue: { entries: [queueEntry({ id: 5, account_username: 'alice' })] } })

    render(<OnboardingActivityTab />)
    expect(await screen.findByText('@alice')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/api/onboarding/queue/5'), expect.objectContaining({ method: 'DELETE' }))
  })

  it('shows an error and leaves the row in place when the removal request fails', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return Promise.resolve({ ok: false, statusText: 'Signup not found', json: async () => ({ error: 'Signup not found' }) })
      }
      if (url.includes('/api/onboarding/queue')) {
        return Promise.resolve({ ok: true, json: async () => ({ entries: [queueEntry({ id: 5, account_username: 'alice' })], total: 1 }) })
      }
      return Promise.resolve({ ok: true, json: async () => ({ entries: [], total: 0 }) })
    }))

    render(<OnboardingActivityTab />)
    expect(await screen.findByText('@alice')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText(/Failed to remove @alice/)).toBeInTheDocument()
    expect(screen.getByText('@alice')).toBeInTheDocument()
  })

  it('steps back a page when removing the only entry on a page beyond the first, instead of showing a false empty state', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const page1Entries = Array.from({ length: 50 }, (_, i) => queueEntry({ id: i + 1, account_id: String(i + 1), account_username: `user${i}` }))

    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return Promise.resolve({ ok: true, json: async () => ({ ok: true }) })
      }
      if (url.includes('/api/onboarding/sends')) {
        return Promise.resolve({ ok: true, json: async () => ({ entries: [], total: 0 }) })
      }
      if (url.includes('offset=50')) {
        return Promise.resolve({ ok: true, json: async () => ({ entries: [queueEntry({ id: 51, account_username: 'lastOnPage2' })], total: 51 }) })
      }
      return Promise.resolve({ ok: true, json: async () => ({ entries: page1Entries, total: 51 }) })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<OnboardingActivityTab />)
    await screen.findByText('Page 1 of 2')

    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('@lastOnPage2')

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))

    // Steps back to page 1 (re-fetches offset=0) rather than fetching the
    // now out-of-range offset=50 and showing a false empty state.
    expect(await screen.findByText('Page 1 of 2')).toBeInTheDocument()
    expect(screen.queryByText('No signups discovered yet.')).not.toBeInTheDocument()
    const queueGetUrls = fetchMock.mock.calls
      .filter(c => !(c[1] as RequestInit | undefined)?.method)
      .map(c => c[0] as string)
      .filter(u => u.includes('/api/onboarding/queue'))
    expect(queueGetUrls[queueGetUrls.length - 1]).toContain('offset=0')
  })

  it('hides pagination controls when there is only one page', async () => {
    mockEndpoints({ queue: { entries: [queueEntry()], total: 1 } })
    render(<OnboardingActivityTab />)
    await screen.findByText('@alice')
    expect(screen.queryByText(/Page \d+ of \d+/)).not.toBeInTheDocument()
  })

  it('shows page info and disables Previous on the first page', async () => {
    mockEndpoints({ queue: { entries: Array.from({ length: 50 }, (_, i) => queueEntry({ id: i + 1, account_id: String(i + 1) })), total: 120 } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('Page 1 of 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '« First' })).not.toBeInTheDocument()
  })

  it('advances to the next page and refetches the queue with the new offset, independently of Recently Sent', async () => {
    let queueCall = 0
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/api/onboarding/queue')) {
        queueCall++
        const entries = queueCall === 1 ? [queueEntry()] : [queueEntry({ id: 2, account_username: 'carol' })]
        return Promise.resolve({ ok: true, json: async () => ({ entries, total: 120 }) })
      }
      return Promise.resolve({ ok: true, json: async () => ({ entries: [], total: 0 }) })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<OnboardingActivityTab />)
    await screen.findByText('Page 1 of 3')

    await userEvent.click(screen.getByRole('button', { name: 'Next' }))

    await waitFor(() => expect(screen.getByText('Page 2 of 3')).toBeInTheDocument())
    expect(screen.getByText('@carol')).toBeInTheDocument()
    const queueCalls = fetchMock.mock.calls.map(c => c[0] as string).filter(u => u.includes('/api/onboarding/queue'))
    expect(queueCalls[1]).toContain('offset=50')
    // Recently Sent has its own empty state here and never re-fetches —
    // Pending's page change doesn't touch it.
    expect(screen.getByText('No onboarding posts have been sent yet.')).toBeInTheDocument()
  })
})

describe('OnboardingActivityTab — recently sent', () => {
  it('links to the actual sent post', async () => {
    mockEndpoints({ sends: { entries: [sendEntry({ account_username: 'alice', status_url: 'https://mastodon.example/@bot/109' })], total: 1 } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('@alice')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View post ↗' })).toHaveAttribute('href', 'https://mastodon.example/@bot/109')
  })

  it('refetches with a username param after the debounce delay, and resets to page 1', async () => {
    const fetchMock = mockEndpoints({ sends: { entries: [sendEntry({ account_username: 'alice' })], total: 1 } })
    render(<OnboardingActivityTab />)
    await screen.findByText('@alice')

    await userEvent.type(screen.getByPlaceholderText('Filter by username…'), 'alice')
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => typeof url === 'string' && url.includes('/api/onboarding/sends') && url.includes('username=alice'))
      expect(call).toBeDefined()
    }, { timeout: 1000 })
  })

  it('fires exactly one fetch (at offset=0) when the search term changes while on a later page', async () => {
    const page1Entries = Array.from({ length: 50 }, (_, i) => sendEntry({ id: i + 1, account_id: String(i + 1) }))
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/api/onboarding/queue')) {
        return Promise.resolve({ ok: true, json: async () => ({ entries: [], total: 0 }) })
      }
      if (url.includes('offset=50')) {
        return Promise.resolve({ ok: true, json: async () => ({ entries: [sendEntry({ id: 51, account_username: 'onPage2' })], total: 120 }) })
      }
      return Promise.resolve({ ok: true, json: async () => ({ entries: page1Entries, total: 120 }) })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<OnboardingActivityTab />)
    await screen.findByText('Page 1 of 3')

    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('@onPage2')
    fetchMock.mockClear()

    await userEvent.type(screen.getByPlaceholderText('Filter by username…'), 'x')
    await waitFor(() => {
      const sendsCalls = fetchMock.mock.calls.filter(([url]) => typeof url === 'string' && url.includes('/api/onboarding/sends'))
      expect(sendsCalls.length).toBeGreaterThan(0)
    }, { timeout: 1000 })

    const sendsCalls = fetchMock.mock.calls.filter(([url]) => typeof url === 'string' && url.includes('/api/onboarding/sends'))
    expect(sendsCalls).toHaveLength(1)
    expect(sendsCalls[0][0]).toContain('offset=0')
    expect(sendsCalls[0][0]).toContain('username=x')
  })

  it('shows a search-specific empty state instead of the generic one once a filter is active', async () => {
    mockEndpoints({ sends: { entries: [], total: 0 } })
    render(<OnboardingActivityTab />)
    await screen.findByText('No onboarding posts have been sent yet.')

    await userEvent.type(screen.getByPlaceholderText('Filter by username…'), 'nobody')
    await waitFor(() => expect(screen.getByText('No sends match "nobody".')).toBeInTheDocument(), { timeout: 1000 })
    expect(screen.queryByText('No onboarding posts have been sent yet.')).not.toBeInTheDocument()
  })

  it('shows a fallback when a sent entry has no status url', async () => {
    mockEndpoints({ sends: { entries: [sendEntry({ account_username: 'alice', status_url: null })], total: 1 } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('@alice')).toBeInTheDocument()
    expect(screen.getByText('no link available')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'View post ↗' })).not.toBeInTheDocument()
  })

  it('shows the delay, language, and conditions as they were at send time', async () => {
    mockEndpoints({
      sends: {
        entries: [sendEntry({
          account_username: 'alice', delay_minutes: 4320, target_locale: 'fr',
          conditions: [{ field: 'followers_count', operator: '>', value: 5 }], condition_match: 'all',
        })],
        total: 1,
      },
    })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('@alice')).toBeInTheDocument()
    expect(screen.getByText('3 days after joining')).toBeInTheDocument()
    expect(screen.getByText('🌐 fr')).toBeInTheDocument()
    expect(screen.getByText('🔎 Followers > 5')).toBeInTheDocument()
  })

  it('omits the snapshot badges for a pre-migration row with no snapshot data', async () => {
    mockEndpoints({
      sends: {
        entries: [sendEntry({
          account_username: 'alice',
          delay_minutes: null, condition_match: null, conditions: [], target_locale: null, excluded_locales: [],
        })],
        total: 1,
      },
    })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('@alice')).toBeInTheDocument()
    expect(screen.queryByText(/after joining/)).not.toBeInTheDocument()
  })

  it('hides pagination controls when there is only one page', async () => {
    mockEndpoints({ sends: { entries: [sendEntry()], total: 1 } })
    render(<OnboardingActivityTab />)
    await screen.findByText('@alice')
    expect(screen.queryByText(/Page \d+ of \d+/)).not.toBeInTheDocument()
  })

  it('shows page info and disables Previous on the first page', async () => {
    mockEndpoints({ sends: { entries: Array.from({ length: 50 }, (_, i) => sendEntry({ id: i + 1, account_id: String(i + 1) })), total: 120 } })
    render(<OnboardingActivityTab />)
    expect(await screen.findByText('Page 1 of 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '« First' })).not.toBeInTheDocument()
  })

  it('advances to the next page and refetches sends with the new offset', async () => {
    let sendsCall = 0
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/api/onboarding/queue')) {
        return Promise.resolve({ ok: true, json: async () => ({ entries: [], total: 0 }) })
      }
      sendsCall++
      const entries = sendsCall === 1 ? [sendEntry()] : [sendEntry({ id: 2, account_username: 'carol' })]
      return Promise.resolve({ ok: true, json: async () => ({ entries, total: 120 }) })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<OnboardingActivityTab />)
    await screen.findByText('Page 1 of 3')

    await userEvent.click(screen.getByRole('button', { name: 'Next' }))

    await waitFor(() => expect(screen.getByText('Page 2 of 3')).toBeInTheDocument())
    expect(screen.getByText('@carol')).toBeInTheDocument()
    const sendsCalls = fetchMock.mock.calls.map(c => c[0] as string).filter(u => u.includes('/api/onboarding/sends'))
    expect(sendsCalls[1]).toContain('offset=50')
  })
})
