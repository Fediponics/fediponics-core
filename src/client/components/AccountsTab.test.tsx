// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import AccountsTab from './AccountsTab.tsx'
import { invalidateWarningPresets } from '../lib/warningPresets.ts'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => localStorage.clear())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function acc(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    username: 'alice',
    domain: null,
    created_at: '2024-01-01T00:00:00Z',
    email: 'alice@example.com',
    ip: null,
    role: null,
    confirmed: true,
    suspended: false,
    silenced: false,
    disabled: false,
    approved: true,
    invite_request: null,
    account: { display_name: 'Alice', avatar: 'https://mastodon.example/a.png', followers_count: 3, following_count: 5, statuses_count: 9 },
    ...overrides,
  }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (url.startsWith('/api/admin/accounts?pending=true&limit=200')) return jsonResponse({ data: [] })
    if (url.startsWith('/api/admin/accounts')) return jsonResponse({ data: [], nextMaxId: null })
    return jsonResponse({}, false)
  })
}

function LocationDisplay() {
  const location = useLocation()
  return <div data-testid="location">{location.pathname}{location.search}</div>
}

function renderTab(initialEntries: string[] = ['/']) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <LocationDisplay />
      <AccountsTab instanceUrl="https://mastodon.example" />
    </MemoryRouter>
  )
}

describe('AccountsTab — loading & empty state', () => {
  it('shows a loading state before accounts resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    renderTab()
    expect(screen.getByText('Loading accounts...')).toBeInTheDocument()
  })

  it('shows an empty state when there are no accounts', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    expect(await screen.findByText('No accounts found')).toBeInTheDocument()
  })

  it('shows an error message when the request fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/admin/accounts?limit=20': () => jsonResponse({ error: 'boom' }, false) }))
    renderTab()
    expect(await screen.findByText('boom')).toBeInTheDocument()
  })
})

describe('AccountsTab — listing accounts', () => {
  it('renders an account with its stats and badges', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts?limit=20': () => jsonResponse({ data: [acc({ suspended: true, role: { name: 'Moderator' } })], nextMaxId: null }),
    }))
    renderTab()
    expect(await screen.findByText('Alice')).toBeInTheDocument()
    expect(screen.getByText('@alice')).toBeInTheDocument()
    expect(screen.getByText('Moderator')).toBeInTheDocument()
    expect(screen.getByText('Suspended', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByText('3 followers · 5 following · 9 posts')).toBeInTheDocument()
  })

  it('blurs the email when demo mode is enabled', async () => {
    localStorage.setItem('demoMode', '1')
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts?limit=20': () => jsonResponse({ data: [acc()], nextMaxId: null }),
    }))
    renderTab()
    expect(await screen.findByText('alice@example.com')).toHaveClass('blur-sm')
  })

  it('shows a Pending badge and approve/reject actions for unapproved accounts', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts?limit=20': () => jsonResponse({ data: [acc({ approved: false, invite_request: 'please let me in' })], nextMaxId: null }),
      'POST /api/admin/accounts/a1/approve': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('Pending', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByText('please let me in')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/accounts/a1/approve', expect.objectContaining({ method: 'POST' })))
  })
})

describe('AccountsTab — filters and search', () => {
  it('refetches with the pending filter applied', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('No accounts found')

    await userEvent.click(screen.getByRole('button', { name: 'Pending' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => typeof url === 'string' && url.includes('pending=true') && !url.includes('limit=200'))
      expect(call).toBeDefined()
    })
  })

  it('searches by username', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('No accounts found')

    await userEvent.type(screen.getByPlaceholderText('Search username...'), 'bob')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => typeof url === 'string' && url.includes('username=bob'))
      expect(call).toBeDefined()
    })
  })

  it('shows a pending count badge', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts?pending=true&limit=200': () => jsonResponse({ data: [acc(), acc({ id: 'a2' })] }),
    }))
    renderTab()
    await screen.findByText('No accounts found')
    expect(await screen.findByText('2')).toBeInTheDocument()
  })
})

describe('AccountsTab — URL syncing', () => {
  it('updates the URL when a filter is applied and clears it on "All"', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    await screen.findByText('No accounts found')

    await userEvent.click(screen.getByRole('button', { name: 'Pending' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('filter=pending'))

    await userEvent.click(screen.getByRole('button', { name: 'All' }))
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('filter='))
  })

  it('updates the URL when a search is submitted', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    await screen.findByText('No accounts found')

    await userEvent.type(screen.getByPlaceholderText('Search username...'), 'bob')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('q=bob'))
  })

  it('initializes the filter from the URL on mount', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    renderTab(['/?filter=silenced'])

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => typeof url === 'string' && url.includes('silenced=true'))
      expect(call).toBeDefined()
    })
    expect(screen.getByRole('button', { name: 'Silenced' })).toHaveClass('bg-indigo-600')
  })

  it('initializes the search from the URL on mount', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    renderTab(['/?q=bob'])

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => typeof url === 'string' && url.includes('username=bob'))
      expect(call).toBeDefined()
    })
    expect(screen.getByPlaceholderText('Search username...')).toHaveValue('bob')
  })

  it('clears the search input, committed search, and URL via the clear button', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('No accounts found')

    const input = screen.getByPlaceholderText('Search username...')
    expect(screen.queryByLabelText('Clear search')).not.toBeInTheDocument()

    await userEvent.type(input, 'bob')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('q=bob'))

    await userEvent.click(screen.getByLabelText('Clear search'))
    expect(input).toHaveValue('')
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('q='))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/admin/accounts?limit=20')
      expect(call).toBeDefined()
    })
  })
})

describe('AccountsTab — moderation actions', () => {
  it('asks in a modal before performing a destructive action', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts?limit=20': () => jsonResponse({ data: [acc()], nextMaxId: null }),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('@alice')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/admin/accounts/a1/action')).toBe(false)
  })

  it("fills a preset's {display_name} with the account's display name", async () => {
    invalidateWarningPresets()
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts?limit=20': () => jsonResponse({ data: [acc()], nextMaxId: null }),
      'GET /api/warning-presets': () => jsonResponse({ presets: [{ id: 1, title: 'Hi', text: 'Hi {display_name}' }] }),
    }))
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Warning preset' }), 'Hi')
    expect(screen.getByRole('textbox', { name: /Custom warning/ })).toHaveValue('Hi Alice')
  })

  it('suspends an account with the custom warning when confirmed', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts?limit=20': () => jsonResponse({ data: [acc()], nextMaxId: null }),
      'POST /api/admin/accounts/a1/action': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.type(screen.getByRole('textbox', { name: /Custom warning/ }), 'Spam')
    await userEvent.click(screen.getByRole('button', { name: 'Suspend account' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/admin/accounts/a1/action')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({
        type: 'suspend', username: 'alice', text: 'Spam', send_email_notification: true,
      })
    })
  })

  it('keeps the modal open on Escape while the action is running', async () => {
    let finish: (v: unknown) => void = () => {}
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts?limit=20': () => jsonResponse({ data: [acc()], nextMaxId: null }),
      'POST /api/admin/accounts/a1/action': () => new Promise((r) => { finish = r }),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.click(screen.getByRole('button', { name: 'Suspend account' }))
    await userEvent.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    finish(jsonResponse({}))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('says the action was applied when only the refresh afterwards fails', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    let listCalls = 0
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts?limit=20': () => (++listCalls === 1
        ? jsonResponse({ data: [acc()], nextMaxId: null })
        : Promise.reject(new Error('network down'))),
      'POST /api/admin/accounts/a1/action': () => jsonResponse({}),
    }))
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.click(screen.getByRole('button', { name: 'Suspend account' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(alertSpy).not.toHaveBeenCalledWith(expect.stringMatching(/^Action failed/))
    alertSpy.mockRestore()
  })

  it('shows an Unsuspend button for suspended accounts and reverses the action', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts?limit=20': () => jsonResponse({ data: [acc({ suspended: true })], nextMaxId: null }),
      'POST /api/admin/accounts/a1/unsuspend': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Unsuspend' }))
    await userEvent.click(screen.getByRole('button', { name: 'Unsuspend account' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/accounts/a1/unsuspend', expect.objectContaining({ method: 'POST' })))
  })

  it('blocks the email domain from the account row', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts?limit=20': () => jsonResponse({ data: [acc()], nextMaxId: null }),
      'POST /api/admin/email_domain_blocks': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByTitle('Block email domain @example.com'))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/admin/email_domain_blocks')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ domain: 'example.com' })
    })
  })
})

describe('AccountsTab — pagination', () => {
  it('shows Next and pages forward using the cursor', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts?limit=20': () => jsonResponse({ data: [acc()], nextMaxId: 'cursor-2' }),
      'GET /api/admin/accounts?limit=20&max_id=cursor-2': () => jsonResponse({ data: [acc({ id: 'a2', username: 'bob' })], nextMaxId: null }),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getAllByRole('button', { name: 'Next →' })[0])
    expect(await screen.findByText('@bob')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '« First' })[0]).toBeInTheDocument()
  })
})
