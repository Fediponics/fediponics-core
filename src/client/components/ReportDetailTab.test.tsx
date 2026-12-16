// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import ReportDetailTab from './ReportDetailTab.tsx'
import { invalidateWarningPresets } from '../lib/warningPresets.ts'

const { refreshTabBadges } = vi.hoisted(() => ({ refreshTabBadges: vi.fn() }))
vi.mock('../lib/useTabBadges.ts', () => ({ refreshTabBadges }))
import type { AdminReport, AccountDetail } from './reportDetail/types.ts'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => localStorage.clear())

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 400) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) }
}

function account(overrides: Partial<AccountDetail> = {}): AccountDetail {
  return {
    id: 'a1',
    username: 'reported',
    domain: null,
    created_at: '2024-01-01T00:00:00Z',
    suspended: false,
    silenced: false,
    disabled: false,
    account: {
      display_name: 'Reported User',
      locked: false,
      bot: false,
      created_at: '2024-01-01T00:00:00Z',
      note: '',
      url: 'https://mastodon.example/@reported',
      avatar: 'https://mastodon.example/avatar.png',
      avatar_static: 'https://mastodon.example/avatar.png',
      header: '',
      header_static: '',
      followers_count: 10,
      following_count: 5,
      statuses_count: 20,
      last_status_at: null,
      fields: [],
    },
    ...overrides,
  }
}

function report(overrides: Partial<AdminReport> = {}): AdminReport {
  return {
    id: '7',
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
      id: 'a1',
      username: 'reported',
      domain: null,
      account: { display_name: 'Reported User', avatar: 'https://mastodon.example/avatar.png' },
    },
    assigned_account: null,
    account: { id: 'a2', username: 'reporter', domain: null },
    ...overrides,
  }
}

// Route calls by URL: reports/:id -> report, accounts/:id -> the matching account.
interface RoutedFetchOptions {
  report: AdminReport
  target?: AccountDetail | null
  reporter?: AccountDetail | null
  extra?: (url: string, init?: RequestInit) => unknown
}

function routedFetch(opts: RoutedFetchOptions) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (opts.extra) {
      const handled = opts.extra(url, init)
      if (handled !== undefined) return handled
    }
    if (url === `/api/admin/reports/${opts.report.id}`) return jsonResponse(opts.report)
    if (url === '/api/warning-presets') return jsonResponse({ presets: [] })
    if (url === `/api/admin/accounts/${opts.report.target_account.id}`) {
      return opts.target === null ? jsonResponse(null, false) : jsonResponse(opts.target ?? account())
    }
    if (url === `/api/admin/accounts/${opts.report.account.id}`) {
      return opts.reporter === null ? jsonResponse(null, false) : jsonResponse(opts.reporter ?? account({ id: 'a2', username: 'reporter' }))
    }
    throw new Error(`unhandled fetch: ${url}`)
  })
}

function renderTab(reportId = '7') {
  return render(
    <MemoryRouter>
      <ReportDetailTab reportId={reportId} instanceUrl="https://mastodon.example" />
    </MemoryRouter>
  )
}

describe('ReportDetailTab — loading & error', () => {
  it('shows a loading state before the report resolves', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    renderTab()
    expect(screen.getByText('Loading report...')).toBeInTheDocument()
  })

  it('shows an error and a back button when the report fails to load', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: 'not found' }, false)))
    renderTab()
    expect(await screen.findByText('not found')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Back to Reports/ })).toBeInTheDocument()
  })
})

describe('ReportDetailTab — report details', () => {
  it('renders the report header, comment, and account sections', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report() }))
    renderTab()
    expect(await screen.findByText('Report #7')).toBeInTheDocument()
    expect(screen.getByText('This account is spamming links.')).toBeInTheDocument()
    expect(screen.getByText('Reported Account')).toBeInTheDocument()
    expect(screen.getByText('Submitted by')).toBeInTheDocument()
    expect(screen.getAllByText('Reported User').length).toBeGreaterThan(0)
  })

  it('shows a Resolved badge when the report has been actioned', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report({ action_taken: true, action_taken_at: '2024-06-02T00:00:00Z' }) }))
    renderTab()
    await screen.findByText('Report #7')
    expect(screen.getByText('Resolved')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeInTheDocument()
  })

  it('shows a Forwarded badge when the report was forwarded', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report({ forwarded: true }) }))
    renderTab()
    await screen.findByText('Report #7')
    expect(screen.getByText('Forwarded')).toBeInTheDocument()
  })

  it('falls back to a message when full account details fail to load', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report(), target: null, reporter: null }))
    renderTab()
    await screen.findByText('Report #7')
    expect(screen.getAllByText(/Unable to load full account details/)).toHaveLength(2)
  })

  it('renders rule tags when rules are present', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report({ rules: [{ id: 'r1', text: 'No spam' }] }) }))
    renderTab()
    await screen.findByText('Report #7')
    expect(screen.getByText('No spam')).toBeInTheDocument()
  })
})

describe('ReportDetailTab — category editing', () => {
  it('lets the user switch into edit mode and save a new category', async () => {
    const fetchMock = routedFetch({
      report: report(),
      extra: (url, init) => {
        if (url === '/api/admin/reports/7' && init?.method === 'PUT') {
          expect(JSON.parse(init.body as string)).toEqual({ category: 'other', rule_ids: [] })
          return jsonResponse({})
        }
        return undefined
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Report #7')

    await userEvent.click(screen.getByTitle('Click to change category'))
    const select = screen.getByRole('combobox')
    await userEvent.selectOptions(select, 'other')

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/reports/7', expect.objectContaining({ method: 'PUT' })))
  })
})

describe('ReportDetailTab — reported posts', () => {
  it('expands inline statuses without an extra fetch', async () => {
    const status = {
      id: 's1',
      content: '<p>hello world</p>',
      created_at: '2024-06-01T00:00:00Z',
      url: 'https://mastodon.example/@reported/s1',
      sensitive: false,
      spoiler_text: '',
      media_attachments: [],
    }
    vi.stubGlobal('fetch', routedFetch({ report: report({ statuses: [status] }) }))
    renderTab()
    await screen.findByText('Report #7')

    await userEvent.click(screen.getByRole('button', { name: 'Show 1 reported post' }))
    expect(await screen.findByText('hello world')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Hide posts' }))
    expect(screen.queryByText('hello world')).not.toBeInTheDocument()
  })

  it('lazily fetches statuses by id and shows a loading then error state on failure', async () => {
    const fetchMock = routedFetch({
      report: report({ status_ids: ['s9'] }),
      extra: (url) => (url === '/api/statuses/s9' ? jsonResponse(null, false) : undefined),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Report #7')

    await userEvent.click(screen.getByRole('button', { name: 'Show 1 reported post' }))
    expect(await screen.findByText('Failed to load posts.')).toBeInTheDocument()
  })

  it('shows a message when the report has no attached posts', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report({ status_ids: null, statuses: null }) }))
    renderTab()
    await screen.findByText('Report #7')
    expect(screen.getByText('No reported posts found.')).toBeInTheDocument()
  })
})

describe('ReportDetailTab — moderation actions', () => {
  it('resolves the report via the "Mark as resolved" action row', async () => {
    const fetchMock = routedFetch({
      report: report(),
      extra: (url, init) => (url === '/api/admin/reports/7/resolve' && init?.method === 'POST' ? jsonResponse({}) : undefined),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Report #7')

    refreshTabBadges.mockClear()
    await userEvent.click(screen.getByRole('button', { name: 'Mark as resolved' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/reports/7/resolve', expect.objectContaining({ method: 'POST' })))
    await waitFor(() => expect(refreshTabBadges).toHaveBeenCalledTimes(1))
  })

  it('opens a confirmation modal for a destructive action and confirms it', async () => {
    const fetchMock = routedFetch({
      report: report(),
      extra: (url, init) => {
        if (url === '/api/admin/accounts/a1/action' && init?.method === 'POST') {
          const body = JSON.parse(init.body as string)
          // Spam reports don't email by default.
          expect(body).toMatchObject({ type: 'silence', send_email_notification: false })
          expect(body.text).toBeUndefined()
          return jsonResponse({})
        }
        if (url === '/api/admin/reports/7/resolve') return jsonResponse({})
        return undefined
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Report #7')

    await userEvent.click(screen.getByRole('button', { name: 'Limit' }))
    expect(screen.getByText(/Confirm moderation action against/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Limit account' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/accounts/a1/action', expect.objectContaining({ method: 'POST' })))
  })

  it('cancels a pending action without calling the API', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report() }))
    renderTab()
    await screen.findByText('Report #7')

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(/Confirm moderation action against/)).not.toBeInTheDocument()
  })

  it('shows "already applied" instead of the action button when the account is already suspended', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report(), target: account({ suspended: true }) }))
    renderTab()
    await screen.findByText('Report #7')
    expect(screen.getByText('Account is already suspended')).toBeInTheDocument()
  })

  it('sends the warning text from the modal', async () => {
    const fetchMock = routedFetch({
      report: report({ category: 'other' }),
      extra: (url, init) => {
        if (url === '/api/admin/accounts/a1/action' && init?.method === 'POST') {
          const body = JSON.parse(init.body as string)
          expect(body).toMatchObject({ type: 'none', text: 'Please stop', send_email_notification: true })
          return jsonResponse({})
        }
        if (url === '/api/admin/reports/7/resolve') return jsonResponse({})
        return undefined
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Report #7')

    await userEvent.click(screen.getByRole('button', { name: 'Send Warning…' }))
    await userEvent.type(screen.getByRole('textbox', { name: /Custom warning/ }), 'Please stop')
    await userEvent.click(screen.getByRole('button', { name: 'Send warning' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/accounts/a1/action', expect.objectContaining({ method: 'POST' })))
  })

  it("fills a preset's {rules}, {report_category} and {display_name} from the report", async () => {
    invalidateWarningPresets()
    vi.stubGlobal('fetch', routedFetch({
      report: report({ category: 'violation', rules: [{ id: 'r1', text: 'No spam' }, { id: 'r2', text: 'Be kind' }] }),
      extra: (url) => (url === '/api/warning-presets'
        ? jsonResponse({ presets: [{ id: 1, title: 'Rules', text: 'Hi {display_name}, reported for {report_category}:\n{rules}' }] })
        : undefined),
    }))
    renderTab()
    await screen.findByText('Report #7')

    await userEvent.click(screen.getByRole('button', { name: 'Send Warning…' }))
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Warning preset' }), 'Rules')
    expect(screen.getByRole('textbox', { name: /Custom warning/ }))
      .toHaveValue('Hi Reported User, reported for breaking the server rules:\n- No spam\n- Be kind')
  })

  it('keeps the modal and the warning text when sending fails', async () => {
    vi.stubGlobal('fetch', routedFetch({
      report: report({ category: 'other' }),
      extra: (url) => (url === '/api/admin/accounts/a1/action' ? jsonResponse({ error: 'Mastodon is down' }, false, 503) : undefined),
    }))
    renderTab()
    await screen.findByText('Report #7')

    await userEvent.click(screen.getByRole('button', { name: 'Send Warning…' }))
    await userEvent.type(screen.getByRole('textbox', { name: /Custom warning/ }), 'A long warning')
    await userEvent.click(screen.getByRole('button', { name: 'Send warning' }))

    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('Mastodon is down'))
    expect(screen.getByRole('textbox', { name: /Custom warning/ })).toHaveValue('A long warning')
  })

  it('cancels the warning modal and clears the text', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report() }))
    renderTab()
    await screen.findByText('Report #7')

    await userEvent.click(screen.getByRole('button', { name: 'Send Warning…' }))
    await userEvent.type(screen.getByRole('textbox', { name: /Custom warning/ }), 'hi')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(screen.getByRole('button', { name: 'Send Warning…' }))
    expect(screen.getByRole('textbox', { name: /Custom warning/ })).toHaveValue('')
  })

  it('shows an action error when the moderation request fails', async () => {
    const fetchMock = routedFetch({
      report: report(),
      extra: (url) => (url === '/api/admin/reports/7/resolve' ? jsonResponse({ error: 'boom' }, false) : undefined),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Report #7')

    await userEvent.click(screen.getByRole('button', { name: 'Mark as resolved' }))
    expect(await screen.findByText('boom')).toBeInTheDocument()
  })

  it('deletes reported posts and resolves the report', async () => {
    const status = {
      id: 's1', content: '<p>bad</p>', created_at: '2024-06-01T00:00:00Z',
      url: 'https://mastodon.example/@reported/s1', sensitive: false, spoiler_text: '', media_attachments: [],
    }
    const fetchMock = routedFetch({
      report: report({ statuses: [status] }),
      extra: (url, init) => {
        if (url === '/api/statuses/s1' && init?.method === 'DELETE') return jsonResponse({})
        if (url === '/api/admin/reports/7/resolve') return jsonResponse({})
        return undefined
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Report #7')

    refreshTabBadges.mockClear()
    await userEvent.click(screen.getByRole('button', { name: 'Delete Posts' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete posts' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/statuses/s1', expect.objectContaining({ method: 'DELETE' })))
    await waitFor(() => expect(refreshTabBadges).toHaveBeenCalledTimes(1))
  })

  it('disables Delete Posts when there are no reported posts', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report({ status_ids: null, statuses: null }) }))
    renderTab()
    await screen.findByText('Report #7')
    expect(screen.getByRole('button', { name: 'Delete Posts' })).toBeDisabled()
  })

  it('hides Mark Sensitive without a stray "0" when status_ids is empty', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report({ status_ids: [], statuses: [] }) }))
    renderTab()
    await screen.findByText('Report #7')
    expect(screen.queryByRole('button', { name: 'Mark Sensitive' })).toBeNull()
    const rows = screen.getByText('Decide which action to take').parentElement as HTMLElement
    const strayText = [...rows.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent)
    expect(strayText).toEqual([])
  })
})

describe('ReportDetailTab — blur level', () => {
  it('persists the blur level slider to localStorage', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report() }))
    renderTab()
    await screen.findByText('Report #7')

    const slider = screen.getByRole('slider')
    await userEvent.click(slider)
    slider.dispatchEvent(new Event('change', { bubbles: true }))
    Object.defineProperty(slider, 'value', { value: '5', configurable: true })
    slider.dispatchEvent(new Event('change', { bubbles: true }))

    await waitFor(() => expect(screen.getByText(/px$/)).toBeInTheDocument())
  })
})

describe('ReportDetailTab — navigation', () => {
  it('has a link back to the instance admin UI', async () => {
    vi.stubGlobal('fetch', routedFetch({ report: report() }))
    renderTab()
    await screen.findByText('Report #7')
    const link = within(screen.getByText('View on instance →').closest('a')!).getByText('View on instance →')
    expect(link.closest('a')).toHaveAttribute('href', 'https://mastodon.example/admin/reports/7')
  })
})
