// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import ReportsTab from './ReportsTab.tsx'

const { refreshTabBadges, reportsCountListeners } = vi.hoisted(() => ({
  refreshTabBadges: vi.fn(),
  reportsCountListeners: new Set<() => void>(),
}))
vi.mock('../lib/useTabBadges.ts', () => ({
  refreshTabBadges,
  onOpenReportsChanged: (listener: () => void) => {
    reportsCountListeners.add(listener)
    return () => reportsCountListeners.delete(listener)
  },
}))

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function report(overrides: Record<string, unknown> = {}) {
  return {
    id: '1',
    action_taken: false,
    action_taken_at: null,
    category: 'spam',
    comment: 'This account is spamming links.',
    forwarded: false,
    created_at: '2024-06-01T00:00:00Z',
    status_ids: null,
    statuses: null,
    rule_ids: null,
    rules: null,
    target_account: {
      id: 't1',
      username: 'target',
      domain: null,
      account: { display_name: 'Target User', avatar: 'https://mastodon.example/avatar.png' },
    },
    assigned_account: null,
    account: { id: 'r1', username: 'reporter', domain: null },
    ...overrides,
  }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (url.startsWith('/api/admin/reports')) return jsonResponse({ data: [], nextMaxId: null })
    return jsonResponse({}, false)
  })
}

function renderTab() {
  return render(
    <MemoryRouter>
      <ReportsTab instanceUrl="https://mastodon.example" />
    </MemoryRouter>
  )
}

describe('ReportsTab — loading & empty states', () => {
  it('shows a loading state before reports resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    renderTab()
    expect(screen.getByText('Loading reports...')).toBeInTheDocument()
  })

  it('shows an error message when the request fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/admin/reports?limit=20': () => jsonResponse({ error: 'boom' }, false) }))
    renderTab()
    expect(await screen.findByText('boom')).toBeInTheDocument()
  })

  it('shows "No open reports" when there are none', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    expect(await screen.findByText('No open reports')).toBeInTheDocument()
  })

  it('shows "No resolved reports" when the resolved filter is on and empty', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    await screen.findByText('No open reports')
    await userEvent.click(screen.getByLabelText('Show resolved'))
    expect(await screen.findByText('No resolved reports')).toBeInTheDocument()
  })
})

describe('ReportsTab — listing reports', () => {
  it('renders a report with category, reporter, and comment', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data: [report()], nextMaxId: null }),
    }))
    renderTab()
    expect(await screen.findByText('Target User')).toBeInTheDocument()
    expect(screen.getByText('@target')).toBeInTheDocument()
    expect(screen.getByText('spam')).toBeInTheDocument()
    expect(screen.getByText(/Reported by @reporter/)).toBeInTheDocument()
    expect(screen.getByText('This account is spamming links.')).toBeInTheDocument()
  })

  it('shows a strikes badge when the target has strikes', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({
        data: [report({ target_account: { ...report().target_account, strikes_count: 2 } })],
        nextMaxId: null,
      }),
    }))
    renderTab()
    expect(await screen.findByText('2 strikes')).toBeInTheDocument()
  })

  it('shows a Resolved badge for actioned reports', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data: [report({ action_taken: true })], nextMaxId: null }),
    }))
    renderTab()
    expect(await screen.findByText('Resolved')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeInTheDocument()
  })

  it('links to the report detail page', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data: [report()], nextMaxId: null }),
    }))
    renderTab()
    await screen.findByText('Target User')
    expect(screen.getByText('Target User').closest('a')).toHaveAttribute('href', '/mastodon.example/reports/1')
  })
})

describe('ReportsTab — filters', () => {
  it('refetches when the "Show resolved" checkbox is toggled', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('No open reports')

    await userEvent.click(screen.getByLabelText('Show resolved'))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => typeof url === 'string' && url.includes('resolved=true'))
      expect(call).toBeDefined()
    })
  })

  it('filters reports client-side by reporter locality', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({
        data: [
          report({ id: '1', account: { id: 'r1', username: 'local-reporter', domain: null } }),
          report({ id: '2', account: { id: 'r2', username: 'remote-reporter', domain: 'remote.example' } }),
        ],
        nextMaxId: null,
      }),
    }))
    renderTab()
    await screen.findByText(/Reported by @local-reporter/)
    expect(screen.getByText(/Reported by @remote-reporter/)).toBeInTheDocument()

    await userEvent.selectOptions(screen.getAllByRole('combobox')[0], 'remote')
    expect(screen.queryByText(/Reported by @local-reporter/)).not.toBeInTheDocument()
    expect(screen.getByText(/Reported by @remote-reporter/)).toBeInTheDocument()

    await userEvent.selectOptions(screen.getAllByRole('combobox')[0], 'local')
    expect(screen.getByText(/Reported by @local-reporter/)).toBeInTheDocument()
    expect(screen.queryByText(/Reported by @remote-reporter/)).not.toBeInTheDocument()
  })

  it('filters reports client-side by where the reported account lives', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({
        data: [
          report({ id: '1', target_account: { id: 't1', username: 'here', domain: null, account: { display_name: 'Local Target', avatar: '' } } }),
          report({ id: '2', target_account: { id: 't2', username: 'there', domain: 'remote.example', account: { display_name: 'Remote Target', avatar: '' } } }),
        ],
        nextMaxId: null,
      }),
    }))
    renderTab()
    await screen.findByText('Local Target')

    await userEvent.selectOptions(screen.getAllByRole('combobox')[1], 'remote')
    expect(screen.queryByText('Local Target')).not.toBeInTheDocument()
    expect(screen.getByText('Remote Target')).toBeInTheDocument()

    await userEvent.selectOptions(screen.getAllByRole('combobox')[1], 'local')
    expect(screen.getByText('Local Target')).toBeInTheDocument()
    expect(screen.queryByText('Remote Target')).not.toBeInTheDocument()
  })
})

describe('ReportsTab — search', () => {
  it('searches for an account and filters reports to it', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts?limit=1&username=alice': () => jsonResponse({ data: [{ id: 'a1', username: 'alice', domain: null }] }),
      'GET /api/admin/reports?limit=20&target_account_id=a1': () => jsonResponse({ data: [report({ id: '9' })], nextMaxId: null }),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('No open reports')

    await userEvent.type(screen.getByPlaceholderText('Search by @user, @user@domain, or domain.com'), 'alice')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))

    expect(await screen.findByText('Showing reports about')).toBeInTheDocument()
    expect(screen.getByText('@alice')).toBeInTheDocument()
  })

  it('shows a search error when no account is found', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts?limit=1&username=bob': () => jsonResponse({ data: [] }),
    }))
    renderTab()
    await screen.findByText('No open reports')

    await userEvent.type(screen.getByPlaceholderText('Search by @user, @user@domain, or domain.com'), 'bob')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(await screen.findByText('No account found')).toBeInTheDocument()
  })

  it('clears the search target', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts?limit=1&username=alice': () => jsonResponse({ data: [{ id: 'a1', username: 'alice', domain: null }] }),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('No open reports')

    await userEvent.type(screen.getByPlaceholderText('Search by @user, @user@domain, or domain.com'), 'alice')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByText('Showing reports about')

    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.queryByText('Showing reports about')).not.toBeInTheDocument()
  })
})

describe('ReportsTab — resolve / reopen', () => {
  it('resolves an open report', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data: [report()], nextMaxId: null }),
      'POST /api/admin/reports/1/resolve': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Target User')

    refreshTabBadges.mockClear()
    await userEvent.click(screen.getByRole('button', { name: 'Resolve' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/reports/1/resolve', expect.objectContaining({ method: 'POST' })))
    await waitFor(() => expect(refreshTabBadges).toHaveBeenCalledWith({ quiet: true }))
    expect(refreshTabBadges).toHaveBeenCalledTimes(1)
  })

  it('tells the moderator when resolving fails, and leaves the report open', async () => {
    const alert = vi.fn()
    vi.stubGlobal('alert', alert)
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data: [report()], nextMaxId: null }),
      'POST /api/admin/reports/1/resolve': () => ({ ok: false, status: 500, json: async () => ({ error: 'Mastodon is down' }), text: async () => JSON.stringify({ error: 'Mastodon is down' }), clone() { return this } }),
    }))
    renderTab()
    await screen.findByText('Target User')

    await userEvent.click(screen.getByRole('button', { name: 'Resolve' }))

    await waitFor(() => expect(alert).toHaveBeenCalledWith('Mastodon is down'))
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled()
    expect(screen.queryByText('Resolved')).not.toBeInTheDocument()
  })

  it('explains a Mastodon 403 as a missing admin role', async () => {
    const alert = vi.fn()
    vi.stubGlobal('alert', alert)
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data: [report()], nextMaxId: null }),
      'POST /api/admin/reports/1/resolve': () => ({ ok: false, status: 502, json: async () => ({}), text: async () => JSON.stringify({ error: 'Mastodon returned 403' }), clone() { return this } }),
    }))
    renderTab()
    await screen.findByText('Target User')

    await userEvent.click(screen.getByRole('button', { name: 'Resolve' }))

    await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringMatching(/requires Admin role/)))
  })

  it('reopens a resolved report', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data: [report({ action_taken: true })], nextMaxId: null }),
      'POST /api/admin/reports/1/reopen': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Target User')

    refreshTabBadges.mockClear()
    await userEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/reports/1/reopen', expect.objectContaining({ method: 'POST' })))
    await waitFor(() => expect(refreshTabBadges).toHaveBeenCalledTimes(1))
  })
})

describe('ReportsTab — reported posts', () => {
  it('expands and hides posts for a report', async () => {
    const status = {
      id: 's1', content: '<p>bad content</p>', created_at: '2024-06-01T00:00:00Z',
      url: 'https://mastodon.example/@target/s1', sensitive: false, spoiler_text: '', media_attachments: [],
    }
    const fetchMock = defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data: [report({ status_ids: ['s1'] })], nextMaxId: null }),
      'GET /api/statuses/s1': () => jsonResponse(status),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Target User')

    await userEvent.click(screen.getByRole('button', { name: 'Show 1 post' }))
    expect(await screen.findByText('bad content')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Hide posts' }))
    expect(screen.queryByText('bad content')).not.toBeInTheDocument()
  })

  it('shows an error when posts fail to load', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data: [report({ status_ids: ['s1'] })], nextMaxId: null }),
      'GET /api/statuses/s1': () => jsonResponse({}, false),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Target User')

    await userEvent.click(screen.getByRole('button', { name: 'Show 1 post' }))
    expect(await screen.findByText('Failed to load posts.')).toBeInTheDocument()
  })
})

describe('ReportsTab — pagination', () => {
  it('pages forward and back through reports', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data: [report({ id: '1' })], nextMaxId: 'cursor-2' }),
      'GET /api/admin/reports?limit=20&max_id=cursor-2': () => jsonResponse({ data: [report({ id: '2', target_account: { ...report().target_account, username: 'other' } })], nextMaxId: null }),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Target User')

    await userEvent.click(screen.getAllByRole('button', { name: 'Next →' })[0])
    expect(await screen.findByText('@other')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '« First' })[0]).toBeInTheDocument()
  })
})

describe('ReportsTab — sidebar report changes', () => {
  it('drops a background reload that lands after a newer foreground load', async () => {
    let releaseStale: (() => void) | undefined
    let call = 0
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/reports?limit=20': () => {
        call += 1
        if (call === 1) return jsonResponse({ data: [report({ id: '1' })], nextMaxId: null })
        // The background reload: held until after the resolved view has loaded.
        const stale = jsonResponse({ data: [report({ id: '9', target_account: { ...report().target_account, username: 'stale' } })], nextMaxId: null })
        return new Promise(resolve => { releaseStale = () => resolve(stale) })
      },
      'GET /api/admin/reports?limit=20&resolved=true': () => jsonResponse({ data: [], nextMaxId: null }),
    }))
    renderTab()
    await screen.findByText('Target User')

    act(() => reportsCountListeners.forEach(l => l()))
    await waitFor(() => expect(releaseStale).toBeDefined())
    await userEvent.click(screen.getByRole('checkbox'))
    expect(await screen.findByText('No resolved reports')).toBeInTheDocument()

    await act(async () => { releaseStale!() })
    expect(screen.queryByText('@stale')).not.toBeInTheDocument()
    expect(screen.getByText('No resolved reports')).toBeInTheDocument()
  })

  it('reloads the current page in the background when the open reports change', async () => {
    let data = [report({ id: '1' })]
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/reports?limit=20': () => jsonResponse({ data, nextMaxId: null }),
    }))
    renderTab()
    await screen.findByText('Target User')

    data = [report({ id: '2', target_account: { ...report().target_account, username: 'newcomer' } })]
    act(() => reportsCountListeners.forEach(l => l()))

    expect(screen.queryByText('Loading reports...')).not.toBeInTheDocument()
    expect(await screen.findByText('@newcomer')).toBeInTheDocument()
  })
})
