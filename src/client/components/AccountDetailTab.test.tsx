// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import AccountDetailTab from './AccountDetailTab.tsx'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => localStorage.clear())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    username: 'alice',
    domain: null,
    created_at: '2024-01-01T00:00:00Z',
    email: 'alice@example.com',
    ip: '1.2.3.4',
    ips: [],
    confirmed: true,
    suspended: false,
    silenced: false,
    disabled: false,
    approved: true,
    invite_request: null,
    role: null,
    account: {
      display_name: 'Alice',
      locked: false,
      bot: false,
      created_at: '2024-01-01T00:00:00Z',
      note: '<p>hello there</p>',
      url: 'https://mastodon.example/@alice',
      avatar: 'https://mastodon.example/a.png',
      avatar_static: 'https://mastodon.example/a.png',
      header: '',
      header_static: '',
      followers_count: 3,
      following_count: 5,
      statuses_count: 9,
      last_status_at: null,
      fields: [],
    },
    ...overrides,
  }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (url === '/api/admin/accounts/a1') return jsonResponse(account())
    if (url.startsWith('/api/scanner/actions')) return jsonResponse([])
    if (url.startsWith('/api/scanner/scan-results/')) return jsonResponse(null, false)
    return jsonResponse({}, false)
  })
}

function renderTab(appRole: 'owner' | 'admin' | 'user' = 'admin') {
  return render(
    <MemoryRouter>
      <AccountDetailTab accountId="a1" instanceUrl="https://mastodon.example" appRole={appRole} />
    </MemoryRouter>
  )
}

describe('AccountDetailTab — loading & error', () => {
  it('shows a loading state before the account resolves', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    renderTab()
    expect(screen.getByText('Loading account...')).toBeInTheDocument()
  })

  it('shows an error message when the account fails to load', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/admin/accounts/a1': () => jsonResponse({}, false) }))
    renderTab()
    expect(await screen.findByText('Failed to load account')).toBeInTheDocument()
  })
})

describe('AccountDetailTab — profile', () => {
  it('renders display name, handle, bio, and stats', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    expect(await screen.findByText('Alice')).toBeInTheDocument()
    expect(screen.getAllByText('@alice').length).toBeGreaterThan(0)
    expect(screen.getByText('hello there')).toBeInTheDocument()
    expect(screen.getByText('9')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByText('5')).toBeInTheDocument()
  })

  it('shows bot and locked badges', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts/a1': () => jsonResponse(account({ account: { ...account().account, bot: true, locked: true } })),
    }))
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('Bot')).toBeInTheDocument()
    expect(screen.getByText('🔒 Locked')).toBeInTheDocument()
  })

  it('shows status badges for suspended, silenced, disabled, and pending accounts', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts/a1': () => jsonResponse(account({ suspended: true, silenced: true, disabled: true, approved: false })),
    }))
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('Suspended')).toBeInTheDocument()
    expect(screen.getByText('Silenced')).toBeInTheDocument()
    expect(screen.getAllByText('Disabled/Frozen').length).toBeGreaterThan(0)
    expect(screen.getByText('Pending')).toBeInTheDocument()
  })

  it('shows a role badge when the account has a role', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts/a1': () => jsonResponse(account({ role: { id: 'r1', name: 'Moderator', color: '', highlighted: true } })),
    }))
    renderTab()
    expect(await screen.findByText('Moderator')).toBeInTheDocument()
  })

  it('renders verified profile fields', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts/a1': () => jsonResponse(account({
        account: { ...account().account, fields: [{ name: 'Website', value: '<a href="https://example.com">example.com</a>', verified_at: '2024-01-01T00:00:00Z' }] },
      })),
    }))
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('Website')).toBeInTheDocument()
    expect(screen.getByText('example.com')).toBeInTheDocument()
  })
})

describe('AccountDetailTab — admin details', () => {
  it('shows account details rows', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('alice@example.com')).toBeInTheDocument()
    expect(screen.getByText('1.2.3.4')).toBeInTheDocument()
    expect(screen.getByText('a1')).toBeInTheDocument()
  })

  it('blurs the email and IP when demo mode is enabled', async () => {
    localStorage.setItem('demoMode', '1')
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('alice@example.com')).toHaveClass('blur-sm')
    expect(screen.getByText('1.2.3.4')).toHaveClass('blur-sm')
  })

  it('shows IP history entries', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts/a1': () => jsonResponse(account({ ips: [{ ip: '9.9.9.9', used_at: '2024-02-01T00:00:00Z' }] })),
    }))
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('IP History')).toBeInTheDocument()
    expect(screen.getByText('9.9.9.9')).toBeInTheDocument()
  })

  it('shows the invite request text when present', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts/a1': () => jsonResponse(account({ invite_request: 'please let me in' })),
    }))
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('please let me in')).toBeInTheDocument()
  })
})

describe('AccountDetailTab — moderation actions', () => {
  it('confirms before performing a destructive action and refetches on success', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'POST /api/admin/accounts/a1/action': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/admin/accounts/a1/action')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ type: 'suspend', username: 'alice' })
    })
  })

  it('does not perform the action when the confirm dialog is cancelled', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Silence' }))
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/admin/accounts/a1/action')).toBe(false)
  })

  it('shows Unsuspend for a suspended account and reverses it', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts/a1': () => jsonResponse(account({ suspended: true })),
      'POST /api/admin/accounts/a1/unsuspend': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Unsuspend' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/accounts/a1/unsuspend', expect.objectContaining({ method: 'POST' })))
  })

  it('shows Approve and Reject for pending local accounts', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/admin/accounts/a1': () => jsonResponse(account({ approved: false })),
      'POST /api/admin/accounts/a1/approve': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/accounts/a1/approve', expect.objectContaining({ method: 'POST' })))
  })

  it('does not show Approve/Reject for remote accounts even when pending', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/accounts/a1': () => jsonResponse(account({ approved: false, domain: 'remote.example' })),
    }))
    renderTab()
    await screen.findByText('Alice')
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  })
})

describe('AccountDetailTab — bot scanner', () => {
  it('shows scan reasons from the latest scan snapshot', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/scanner/scan-results/a1': () => jsonResponse({ score: 72, scanned_at: 1700000000, reasons: ['suspicious username', 'disposable email'] }),
    }))
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('Bot Scanner Reasons')).toBeInTheDocument()
    expect(screen.getByText('suspicious username')).toBeInTheDocument()
    expect(screen.getByText('disposable email')).toBeInTheDocument()
    expect(screen.getByText('72')).toBeInTheDocument()
  })

  it('runs a dry-run scan and shows the result panel', async () => {
    const fetchMock = defaultFetch({
      'POST /api/scanner/run-account/a1': () => jsonResponse({
        checked: 1, actioned: 0, dry_run: true, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0,
      }),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: '🧪 Dry Run' }))
    expect(await screen.findByText('No changes were made.')).toBeInTheDocument()
    expect(screen.getByText('1 accounts checked')).toBeInTheDocument()
  })
})

describe('AccountDetailTab — action log', () => {
  it('shows an empty state when there are no recorded actions', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('No actions recorded for this account yet.')).toBeInTheDocument()
  })

  it('lists actions and expands details on click', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/scanner/actions?account_id=a1': () => jsonResponse([
        {
          id: 1,
          account_id: 'a1',
          action: 'silenced',
          source: 'scanner',
          actor_username: null,
          score: 65,
          raw_score: 70,
          scan_reasons: ['too many links'],
          scan_ip_country: 'US',
          action_thresholds: { silence: 40, freeze: 60, suspend: 80 },
          dns_data: null,
          before_state: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
          actioned_at: 1700000000,
        },
      ]),
    }))
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByText('Action Log')).toBeInTheDocument()
    expect(screen.getByText('scanner')).toBeInTheDocument()
    expect(screen.getByText('Silence/Limit')).toBeInTheDocument()

    await userEvent.click(screen.getByText('Silence/Limit'))
    expect(await screen.findByText('too many links')).toBeInTheDocument()
    expect(screen.getByText('40')).toBeInTheDocument()
  })
})

describe('AccountDetailTab — navigation', () => {
  it('links to the account on the instance admin UI', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    await screen.findByText('Alice')
    expect(screen.getByTitle('View on server')).toHaveAttribute('href', 'https://mastodon.example/admin/accounts/a1')
  })
})
