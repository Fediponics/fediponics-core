// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FederationTab from './FederationTab.tsx'

// IftasSummaryModule (always mounted) and IftasDenylistsTab (once expanded)
// each open their own EventSource('/api/scanner/stream') to keep the pending
// count live — jsdom has no real EventSource, so every test needs this stub
// even ones that never touch IFTAS at all, since IftasSummaryModule mounts
// unconditionally as part of FederationTab.
class MockEventSource {
  static instances: MockEventSource[] = []
  onmessage: ((e: MessageEvent<string>) => void) | null = null
  url: string
  constructor(url: string) {
    this.url = url
    MockEventSource.instances.push(this)
  }
  close() {}
}

beforeEach(() => {
  MockEventSource.instances = []
  vi.stubGlobal('EventSource', MockEventSource)
})
afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function block(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    domain: 'spam.example',
    created_at: '2024-01-01T00:00:00Z',
    severity: 'suspend',
    reject_media: false,
    reject_reports: false,
    private_comment: null,
    public_comment: null,
    obfuscate: false,
    ...overrides,
  }
}

function allow(overrides: Record<string, unknown> = {}) {
  return { id: 'w1', domain: 'trusted.example', created_at: '2024-01-01T00:00:00Z', ...overrides }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (handlers[url]) return handlers[url]()
    if (url.startsWith('/api/admin/domain_blocks')) return jsonResponse({ data: [], nextMaxId: null })
    if (url.startsWith('/api/admin/domain_allows')) return jsonResponse([])
    return jsonResponse({}, false)
  })
}

describe('FederationTab — Domain Blocks', () => {
  it('shows a loading state before blocks resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<FederationTab />)
    expect(screen.getByText('Loading domain blocks...')).toBeInTheDocument()
  })

  it('shows an empty state when there are no blocks', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<FederationTab />)
    expect(await screen.findByText('No domain blocks configured')).toBeInTheDocument()
  })

  it('renders a block row with its severity and flags', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_blocks?limit=200': () => jsonResponse({ data: [block({ reject_media: true, public_comment: 'spam host' })], nextMaxId: null }),
    }))
    render(<FederationTab />)
    expect(await screen.findByText('spam.example')).toBeInTheDocument()
    expect(screen.getByText('Suspended', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByText('No media')).toBeInTheDocument()
    expect(screen.getByText(/spam host/)).toBeInTheDocument()
  })

  it('filters blocks by search text', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_blocks?limit=200': () => jsonResponse({
        data: [block({ domain: 'spam.example' }), block({ id: 'b2', domain: 'ok.example' })], nextMaxId: null,
      }),
    }))
    render(<FederationTab />)
    await screen.findByText('spam.example')
    expect(screen.getByText('ok.example')).toBeInTheDocument()

    await userEvent.type(screen.getByPlaceholderText('Filter domains...'), 'spam')
    expect(screen.getByText('spam.example')).toBeInTheDocument()
    expect(screen.queryByText('ok.example')).not.toBeInTheDocument()
  })

  it('filters blocks by severity', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_blocks?limit=200': () => jsonResponse({
        data: [block({ domain: 'silenced.example', severity: 'silence' }), block({ id: 'b2', domain: 'suspended.example', severity: 'suspend' })], nextMaxId: null,
      }),
    }))
    render(<FederationTab />)
    await screen.findByText('silenced.example')

    await userEvent.click(screen.getByRole('button', { name: 'Silenced' }))
    expect(screen.getByText('silenced.example')).toBeInTheDocument()
    expect(screen.queryByText('suspended.example')).not.toBeInTheDocument()
  })

  it('adds a new domain block via the form', async () => {
    const fetchMock = defaultFetch({ 'POST /api/admin/domain_blocks': () => jsonResponse({}) })
    vi.stubGlobal('fetch', fetchMock)
    render(<FederationTab />)
    await screen.findByText('No domain blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Block Domain' }))
    await userEvent.type(screen.getByPlaceholderText('example.com'), 'bad.example')
    await userEvent.click(screen.getByRole('button', { name: 'Block Domain' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/admin/domain_blocks')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toMatchObject({ domain: 'bad.example', severity: 'silence' })
    })
  })

  it('deletes a block after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/admin/domain_blocks?limit=200': () => jsonResponse({ data: [block()], nextMaxId: null }),
      'DELETE /api/admin/domain_blocks/b1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<FederationTab />)
    await screen.findByText('spam.example')

    await userEvent.click(screen.getByRole('button', { name: 'Unsuspend' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/domain_blocks/b1', expect.objectContaining({ method: 'DELETE' })))
  })

  it('shows an error message when loading fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/admin/domain_blocks?limit=200': () => jsonResponse({ error: 'nope' }, false) }))
    render(<FederationTab />)
    expect(await screen.findByText('nope')).toBeInTheDocument()
  })
})

describe('FederationTab — IFTAS Denylists module', () => {
  function iftasList(overrides: Record<string, unknown> = {}) {
    return {
      id: 'dni', name: 'DNI', description: 'd', docs_url: 'https://about.iftas.org/library/iftas-dni-list/',
      enabled: false, auto_apply: false, entry_count: 0, last_fetched_at: null, last_error: null, ...overrides,
    }
  }

  it('shows a collapsed summary without opening the full module', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({
        lists: [iftasList({ id: 'dni', enabled: true }), iftasList({ id: 'aud', enabled: false })],
        rate_limited_at: null,
      }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 3 }),
    }))
    render(<FederationTab />)
    expect(await screen.findByText(/1\/2 subscribed/)).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument() // the pending-count badge
    expect(screen.getByText(/Community-vetted lists of spam/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Subscriptions' })).not.toBeInTheDocument()
  })

  it('updates the collapsed pending badge live over SSE, without needing to reopen the panel', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList({ enabled: true })], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 3 }),
    }))
    render(<FederationTab />)
    expect(await screen.findByText('3')).toBeInTheDocument()

    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify({ _type: 'iftas_pending_count', count: 7 }) } as MessageEvent<string>)
    })
    expect(await screen.findByText('7')).toBeInTheDocument()
    expect(screen.queryByText('3')).not.toBeInTheDocument()
  })

  it('flags failing lists and a rate-limit pause in the summary', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({
        lists: [iftasList({ enabled: true, last_error: 'boom' })],
        rate_limited_at: 1700000000,
      }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 0 }),
    }))
    render(<FederationTab />)
    expect(await screen.findByText(/⚠ 1 failing/)).toBeInTheDocument()
    expect(screen.getByText(/⏸ rate-limited/)).toBeInTheDocument()
  })

  it('expands to the full IFTAS UI when clicked', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList()], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 0 }),
      '/api/iftas/token': () => jsonResponse({ current_token_id: null, preferred_token_id: null, username: null, available: [] }),
    }))
    render(<FederationTab />)
    await screen.findByText(/subscribed/)
    expect(screen.queryByRole('button', { name: 'Subscriptions' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByText('IFTAS Denylists'))
    expect(await screen.findByRole('button', { name: 'Subscriptions' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review Queue' })).toBeInTheDocument()
    expect(screen.getByText(/independent trust & safety organization/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Learn more about IFTAS/ })).toHaveAttribute('href', 'https://about.iftas.org/library/denylist-resources/')
  })

  it('links each list to its own IFTAS docs page, so an admin can review what they are subscribing to', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({
        lists: [iftasList({ id: 'aud', name: 'AUD', docs_url: 'https://about.iftas.org/library/iftas-abandoned-and-unmanaged-domain-list/' })],
        rate_limited_at: null,
      }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 0 }),
      '/api/iftas/token': () => jsonResponse({ current_token_id: null, preferred_token_id: null, username: null, available: [] }),
    }))
    render(<FederationTab />)
    await userEvent.click(screen.getByText('IFTAS Denylists'))
    await screen.findByRole('button', { name: 'Subscriptions' })

    const docsLink = screen.getByRole('link', { name: /What's on this list/ })
    expect(docsLink).toHaveAttribute('href', 'https://about.iftas.org/library/iftas-abandoned-and-unmanaged-domain-list/')
    expect(docsLink).toHaveAttribute('target', '_blank')
    expect(docsLink).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('disables the subscription toggle and the auto-apply checkbox when the pinned token lacks admin:write', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList({ id: 'dni', name: 'DNI', enabled: true })], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 0 }),
      '/api/iftas/token': () => jsonResponse({
        current_token_id: 't1',
        preferred_token_id: null,
        username: 'readonly-bot',
        available: [{ id: 't1', username: 'readonly-bot', display_name: null, created_at: 0, scope: 'admin:read' }],
      }),
    }))
    render(<FederationTab />)
    await screen.findByText(/subscribed/)
    await userEvent.click(screen.getByText('IFTAS Denylists'))
    await userEvent.click(await screen.findByRole('button', { name: 'Subscriptions' }))

    expect(await screen.findByText(/doesn't have the/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'DNI subscription' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: /Auto-apply new entries/ })).toBeDisabled()
  })

  it('badges the Review Queue sub-tab with the pending count while still viewing Subscriptions', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList()], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 2 }),
      '/api/iftas/token': () => jsonResponse({ current_token_id: null, preferred_token_id: null, username: null, available: [] }),
    }))
    render(<FederationTab />)
    await userEvent.click(screen.getByText('IFTAS Denylists'))

    const queueTabButton = await screen.findByRole('button', { name: /Review Queue/ })
    expect(queueTabButton).toHaveTextContent('2')
    // Still on Subscriptions — the badge is visible without switching tabs.
    expect(screen.getByRole('button', { name: 'Subscriptions' })).toBeInTheDocument()
  })

  it('updates the Review Queue sub-tab badge live over SSE', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList()], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 2 }),
      '/api/iftas/token': () => jsonResponse({ current_token_id: null, preferred_token_id: null, username: null, available: [] }),
    }))
    render(<FederationTab />)
    await userEvent.click(screen.getByText('IFTAS Denylists'))

    const queueTabButton = await screen.findByRole('button', { name: /Review Queue/ })
    expect(queueTabButton).toHaveTextContent('2')

    // IftasDenylistsTab has no EventSource of its own — it receives the live
    // count as a prop from IftasSummaryModule's single connection, so
    // instances[0] is the only one that exists here.
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify({ _type: 'iftas_pending_count', count: 5 }) } as MessageEvent<string>)
    })
    expect(await screen.findByRole('button', { name: /Review Queue/ })).toHaveTextContent('5')
  })

  it('does not show a badge on the Review Queue tab when the queue is empty', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList()], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 0 }),
      '/api/iftas/token': () => jsonResponse({ current_token_id: null, preferred_token_id: null, username: null, available: [] }),
    }))
    render(<FederationTab />)
    await userEvent.click(screen.getByText('IFTAS Denylists'))

    const queueTabButton = await screen.findByRole('button', { name: 'Review Queue' })
    expect(queueTabButton).toHaveTextContent('Review Queue')
    expect(queueTabButton.textContent).toBe('Review Queue')
  })

  it('explains what the review queue is even when it is empty', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList()], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 0 }),
      '/api/iftas/token': () => jsonResponse({ current_token_id: null, preferred_token_id: null, username: null, available: [] }),
    }))
    render(<FederationTab />)
    await userEvent.click(screen.getByText('IFTAS Denylists'))
    await userEvent.click(await screen.findByRole('button', { name: /Review Queue/ }))

    expect(await screen.findByText('Nothing to review right now.')).toBeInTheDocument()
    expect(screen.getByText(/IFTAS recommends blocking/)).toBeInTheDocument()
  })

  it('explains what the review queue is when it has pending items', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList()], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({
        actions: [{
          id: 'a1', list_ids: ['dni'], domain: 'spam.example', kind: 'new', status: 'pending',
          suggested_severity: 'suspend', suggested_public_comment: null, conflict_note: null, last_error: null, created_at: 0,
        }],
        total: 1,
      }),
      '/api/iftas/token': () => jsonResponse({ current_token_id: null, preferred_token_id: null, username: null, available: [] }),
    }))
    render(<FederationTab />)
    await userEvent.click(screen.getByText('IFTAS Denylists'))
    await userEvent.click(await screen.findByRole('button', { name: /Review Queue/ }))

    expect(await screen.findByText('spam.example')).toBeInTheDocument()
    expect(screen.getByText(/IFTAS recommends blocking/)).toBeInTheDocument()
  })

  it('disables Approve & Block when the session token (not the pinned one) lacks admin:write', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList()], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({
        actions: [{
          id: 'a1', list_ids: ['dni'], domain: 'spam.example', kind: 'new', status: 'pending',
          suggested_severity: 'suspend', suggested_public_comment: null, conflict_note: null, last_error: null, created_at: 0,
        }],
        total: 1,
      }),
      // The pinned "Applies as" token has write — only the interactive
      // session (read from /auth/status, not /api/iftas/token) does not.
      '/api/iftas/token': () => jsonResponse({
        current_token_id: 't1', preferred_token_id: null, username: 'stefan',
        available: [{ id: 't1', username: 'stefan', display_name: null, created_at: 0, scope: 'admin:read admin:write' }],
      }),
      '/auth/status': () => jsonResponse({ authenticated: true, scope: 'admin:read' }),
    }))
    render(<FederationTab />)
    await userEvent.click(screen.getByText('IFTAS Denylists'))
    await userEvent.click(await screen.findByRole('button', { name: /Review Queue/ }))

    expect(await screen.findByText(/Approve & Block and Remove Block are unavailable/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve & Block' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Dismiss' })).not.toBeDisabled()
  })

  it('shows previously dismissed domains under the Dismissed view', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList()], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 0 }),
      '/api/iftas/queue?status=dismissed': () => jsonResponse({
        actions: [{
          id: 'a2', list_ids: ['dni'], domain: 'ignored.example', kind: 'new', status: 'dismissed',
          suggested_severity: 'silence', suggested_public_comment: null, conflict_note: null, last_error: null, created_at: 0,
        }],
        total: 1,
      }),
      '/api/iftas/token': () => jsonResponse({ current_token_id: null, preferred_token_id: null, username: null, available: [] }),
    }))
    render(<FederationTab />)
    await userEvent.click(screen.getByText('IFTAS Denylists'))
    await userEvent.click(await screen.findByRole('button', { name: /Review Queue/ }))
    await screen.findByText('Nothing to review right now.')

    await userEvent.click(screen.getByRole('button', { name: 'Dismissed' }))
    expect(await screen.findByText('ignored.example')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Re-open' })).toBeInTheDocument()
    // Dismissing is otherwise permanent — the empty-queue count is unaffected by dismissed items.
    expect(screen.queryByText(/IFTAS recommends blocking/)).not.toBeInTheDocument()
  })

  it('reopening a dismissed domain moves it back to Pending', async () => {
    const fetchMock = defaultFetch({
      '/api/iftas/subscriptions': () => jsonResponse({ lists: [iftasList()], rate_limited_at: null }),
      '/api/iftas/queue?status=pending': () => jsonResponse({ actions: [], total: 0 }),
      '/api/iftas/queue?status=dismissed': () => jsonResponse({
        actions: [{
          id: 'a2', list_ids: ['dni'], domain: 'ignored.example', kind: 'new', status: 'dismissed',
          suggested_severity: 'silence', suggested_public_comment: null, conflict_note: null, last_error: null, created_at: 0,
        }],
        total: 1,
      }),
      'POST /api/iftas/queue/a2/reopen': () => jsonResponse({ ok: true }),
      '/api/iftas/token': () => jsonResponse({ current_token_id: null, preferred_token_id: null, username: null, available: [] }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<FederationTab />)
    await userEvent.click(screen.getByText('IFTAS Denylists'))
    await userEvent.click(await screen.findByRole('button', { name: /Review Queue/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Dismissed' }))
    await screen.findByText('ignored.example')

    await userEvent.click(screen.getByRole('button', { name: 'Re-open' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/iftas/queue/a2/reopen', expect.objectContaining({ method: 'POST' })))
    expect(screen.queryByText('ignored.example')).not.toBeInTheDocument()

    // Reopening from the Dismissed view creates a new pending item — the
    // Review Queue tab badge must reflect that even though the initial load
    // (mocked at total: 0) never saw it.
    await waitFor(() => expect(screen.getByRole('button', { name: /Review Queue/ })).toHaveTextContent('1'))
  })
})

describe('FederationTab — Domain Allows', () => {
  it('switches to the allows sub-tab and loads allows', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_allows': () => jsonResponse([allow()]),
    }))
    render(<FederationTab />)
    await screen.findByText('No domain blocks configured')

    await userEvent.click(screen.getByRole('button', { name: 'Domain Allows' }))
    expect(await screen.findByText('trusted.example')).toBeInTheDocument()
  })

  it('adds a new domain allow via the form', async () => {
    const fetchMock = defaultFetch({ 'POST /api/admin/domain_allows': () => jsonResponse({}) })
    vi.stubGlobal('fetch', fetchMock)
    render(<FederationTab />)
    await screen.findByText('No domain blocks configured')
    await userEvent.click(screen.getByRole('button', { name: 'Domain Allows' }))
    await screen.findByText('No domain allows configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Allow Domain' }))
    await userEvent.type(screen.getByPlaceholderText('example.com'), 'friend.example')
    await userEvent.click(screen.getByRole('button', { name: 'Allow Domain' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/admin/domain_allows' && (init as RequestInit | undefined)?.method === 'POST')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ domain: 'friend.example' })
    })
  })

  it('removes an allow after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/admin/domain_allows': () => jsonResponse([allow()]),
      'DELETE /api/admin/domain_allows/w1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<FederationTab />)
    await userEvent.click(screen.getByRole('button', { name: 'Domain Allows' }))
    await screen.findByText('trusted.example')

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/domain_allows/w1', expect.objectContaining({ method: 'DELETE' })))
  })
})
