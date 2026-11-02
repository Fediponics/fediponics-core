// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import NotificationsTab from './NotificationsTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function channel(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    instance_id: '1',
    kind: 'slack',
    label: 'Mod log',
    enabled: true,
    created_at: 1700000000,
    last_sent_at: null,
    last_error: null,
    webhook_url_preview: 'https://hooks.slack.com/...xyz',
    matrix_room: null,
    events: ['scanner_action'],
    ...overrides,
  }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (handlers[url]) return handlers[url]()
    if (url === '/api/notifications/channels') return jsonResponse({ channels: [] })
    // Defaults to active so unrelated tests don't have to deal with the
    // webhook warning note; tests that care override this explicitly.
    if (url === '/api/webhook/status') return jsonResponse({ webhook_active: true })
    return jsonResponse({}, false)
  })
}

describe('NotificationsTab — loading & empty state', () => {
  it('shows a loading state before channels resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<NotificationsTab />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('shows an empty state when there are no channels', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<NotificationsTab />)
    expect(await screen.findByText(/No channels configured yet/)).toBeInTheDocument()
  })

  it('reports a failed load instead of an empty list', async () => {
    vi.stubGlobal('fetch', defaultFetch({ '/api/notifications/channels': () => jsonResponse({}, false) }))
    render(<NotificationsTab />)
    expect(await screen.findByText(/Couldn’t load your channels/)).toBeInTheDocument()
    expect(screen.queryByText(/No channels configured yet/)).not.toBeInTheDocument()
  })

  it('renders nothing when locked with no channels', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    const { container } = render(<NotificationsTab locked />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it('still reports a failed load when locked, since channels may need switching off', async () => {
    vi.stubGlobal('fetch', defaultFetch({ '/api/notifications/channels': () => jsonResponse({}, false) }))
    render(<NotificationsTab locked />)
    expect(await screen.findByText(/Couldn’t load your channels/)).toBeInTheDocument()
  })
})

describe('NotificationsTab — listing channels', () => {
  it('renders a channel with its kind and preview URL', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/notifications/channels': () => jsonResponse({ channels: [channel()] }),
    }))
    render(<NotificationsTab />)
    expect(await screen.findByText('Mod log')).toBeInTheDocument()
    expect(screen.getByText('Slack')).toBeInTheDocument()
    expect(screen.getByText('https://hooks.slack.com/...xyz')).toBeInTheDocument()
  })

  it('shows a disabled label and last error for a failing disabled channel', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/notifications/channels': () => jsonResponse({ channels: [channel({ enabled: false, last_error: 'timeout' })] }),
    }))
    render(<NotificationsTab />)
    await screen.findByText('Mod log')
    expect(screen.getByText('disabled')).toBeInTheDocument()
    expect(screen.getByText('Last error: timeout')).toBeInTheDocument()
  })
})

describe('NotificationsTab — add channel', () => {
  it('validates required fields before submitting', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<NotificationsTab />)
    await screen.findByText(/No channels configured yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add channel' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add channel' }))
    expect(await screen.findByText('Label is required')).toBeInTheDocument()
  })

  it('shows Matrix-specific fields when Matrix is selected', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<NotificationsTab />)
    await screen.findByText(/No channels configured yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add channel' }))
    await userEvent.click(screen.getByRole('button', { name: 'Matrix' }))
    expect(screen.getByText('Room ID')).toBeInTheDocument()
    expect(screen.getByText('Access token')).toBeInTheDocument()
    expect(screen.getByText('Homeserver URL')).toBeInTheDocument()
  })

  it('adds a Slack channel and refetches', async () => {
    const fetchMock = defaultFetch({
      'POST /api/notifications/channels': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<NotificationsTab />)
    await screen.findByText(/No channels configured yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add channel' }))
    await userEvent.type(screen.getByPlaceholderText('e.g. #mod-log'), 'Mod alerts')
    await userEvent.type(screen.getByPlaceholderText('https://...'), 'https://hooks.slack.com/services/x')
    await userEvent.click(screen.getByRole('button', { name: 'Add channel' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/notifications/channels' && (init as RequestInit | undefined)?.method === 'POST')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({
        kind: 'slack', label: 'Mod alerts', webhook_url: 'https://hooks.slack.com/services/x', events: ['scanner_action'],
      })
    })
  })

  it('shows a server error message when adding fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'POST /api/notifications/channels': () => jsonResponse({ error: 'invalid webhook url' }, false),
    }))
    render(<NotificationsTab />)
    await screen.findByText(/No channels configured yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add channel' }))
    await userEvent.type(screen.getByPlaceholderText('e.g. #mod-log'), 'Mod alerts')
    await userEvent.type(screen.getByPlaceholderText('https://...'), 'bad-url')
    await userEvent.click(screen.getByRole('button', { name: 'Add channel' }))
    expect(await screen.findByText('invalid webhook url')).toBeInTheDocument()
  })
})

describe('NotificationsTab — event type selection', () => {
  it('shows the New accounts badge on a channel subscribed to it', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/notifications/channels': () => jsonResponse({ channels: [channel({ events: ['scanner_action', 'account_registered'] })] }),
    }))
    render(<NotificationsTab />)
    await screen.findByText('Mod log')
    expect(screen.getByText('Scanner actions')).toBeInTheDocument()
    expect(screen.getByText('New accounts')).toBeInTheDocument()
  })

  it('unchecking the only selected event type blocks submission', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<NotificationsTab />)
    await screen.findByText(/No channels configured yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add channel' }))
    await userEvent.type(screen.getByPlaceholderText('e.g. #mod-log'), 'Mod alerts')
    await userEvent.type(screen.getByPlaceholderText('https://...'), 'https://hooks.slack.com/services/x')
    // 'Scanner actions' is checked by default — uncheck it, leaving no event types selected.
    await userEvent.click(screen.getByText('Scanner actions'))
    await userEvent.click(screen.getByRole('button', { name: 'Add channel' }))
    expect(await screen.findByText('Select at least one event type')).toBeInTheDocument()
  })

  it('adds a channel subscribed to New accounts only', async () => {
    const fetchMock = defaultFetch({
      'POST /api/notifications/channels': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<NotificationsTab />)
    await screen.findByText(/No channels configured yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add channel' }))
    await userEvent.type(screen.getByPlaceholderText('e.g. #mod-log'), 'Signups')
    await userEvent.type(screen.getByPlaceholderText('https://...'), 'https://hooks.slack.com/services/x')
    await userEvent.click(screen.getByText('Scanner actions'))
    await userEvent.click(screen.getByText('New accounts'))
    await userEvent.click(screen.getByRole('button', { name: 'Add channel' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/notifications/channels' && (init as RequestInit | undefined)?.method === 'POST')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({
        kind: 'slack', label: 'Signups', webhook_url: 'https://hooks.slack.com/services/x', events: ['account_registered'],
      })
    })
  })
})

describe('NotificationsTab — webhook-required warning for New accounts', () => {
  it('shows a warning under the New accounts checkbox when the webhook is not configured', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/webhook/status': () => jsonResponse({ webhook_active: false }),
    }))
    render(<MemoryRouter><NotificationsTab instanceHost="mastodon.example" /></MemoryRouter>)
    await screen.findByText(/No channels configured yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add channel' }))
    expect(await screen.findByText(/isn't yet for this instance/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Set it up in Settings' })).toHaveAttribute('href', '/mastodon.example/settings')
  })

  it('shows no warning when the webhook is already configured', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      '/api/webhook/status': () => jsonResponse({ webhook_active: true }),
    }))
    render(<MemoryRouter><NotificationsTab instanceHost="mastodon.example" /></MemoryRouter>)
    await screen.findByText(/No channels configured yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add channel' }))
    expect(screen.getByText('New accounts')).toBeInTheDocument()
    expect(screen.queryByText(/isn't yet for this instance/)).not.toBeInTheDocument()
  })

  it('flags an existing channel subscribed to New accounts when the webhook is not configured', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/notifications/channels': () => jsonResponse({ channels: [channel({ events: ['account_registered'] })] }),
      '/api/webhook/status': () => jsonResponse({ webhook_active: false }),
    }))
    render(<MemoryRouter><NotificationsTab instanceHost="mastodon.example" /></MemoryRouter>)
    await screen.findByText('Mod log')
    expect(await screen.findByText(/won't fire/)).toBeInTheDocument()
  })

  it('does not flag an existing channel subscribed only to Scanner actions', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/notifications/channels': () => jsonResponse({ channels: [channel({ events: ['scanner_action'] })] }),
      '/api/webhook/status': () => jsonResponse({ webhook_active: false }),
    }))
    render(<MemoryRouter><NotificationsTab instanceHost="mastodon.example" /></MemoryRouter>)
    await screen.findByText('Mod log')
    await waitFor(() => expect(screen.queryByText(/won't fire/)).not.toBeInTheDocument())
  })

  it('does not flag a channel when locked, since the plan stops it sending anyway', async () => {
    const fetchMock = defaultFetch({
      'GET /api/notifications/channels': () => jsonResponse({ channels: [channel({ events: ['account_registered'] })] }),
      '/api/webhook/status': () => jsonResponse({ webhook_active: false }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><NotificationsTab instanceHost="mastodon.example" locked /></MemoryRouter>)
    await screen.findByText('Mod log')
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === '/api/webhook/status')).toBe(true))
    expect(screen.queryByText(/won't fire/)).not.toBeInTheDocument()
  })
})

describe('NotificationsTab — toggle, edit, delete, test', () => {
  it('toggles a channel enabled state', async () => {
    const fetchMock = defaultFetch({
      'GET /api/notifications/channels': () => jsonResponse({ channels: [channel()] }),
      'PATCH /api/notifications/channels/1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<NotificationsTab />)
    await screen.findByText('Mod log')

    const toggle = screen.getByText('Mod log').closest('div.flex-1')!.previousElementSibling as HTMLElement
    await userEvent.click(toggle)
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/notifications/channels/1' && (init as RequestInit | undefined)?.method === 'PATCH')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ enabled: false })
    })
  })

  it('deletes a channel after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/notifications/channels': () => jsonResponse({ channels: [channel()] }),
      'DELETE /api/notifications/channels/1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<NotificationsTab />)
    await screen.findByText('Mod log')

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/notifications/channels/1', expect.objectContaining({ method: 'DELETE' })))
  })

  it('sends a test notification and shows the result', async () => {
    const fetchMock = defaultFetch({
      'GET /api/notifications/channels': () => jsonResponse({ channels: [channel()] }),
      'POST /api/notifications/channels/1/test': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<NotificationsTab />)
    await screen.findByText('Mod log')

    await userEvent.click(screen.getByRole('button', { name: 'Test' }))
    expect(await screen.findByRole('button', { name: '✓ Sent' })).toBeInTheDocument()
  })

  it('opens the edit form pre-filled from the secret-bearing endpoint and saves', async () => {
    const fetchMock = defaultFetch({
      'GET /api/notifications/channels': () => jsonResponse({ channels: [channel()] }),
      'GET /api/notifications/channels/1': () => jsonResponse({ channel: { ...channel(), webhook_url: 'https://hooks.slack.com/services/full', config: null } }),
      'PATCH /api/notifications/channels/1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<NotificationsTab />)
    await screen.findByText('Mod log')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(await screen.findByDisplayValue('https://hooks.slack.com/services/full')).toBeInTheDocument()

    const labelInput = screen.getByDisplayValue('Mod log')
    await userEvent.clear(labelInput)
    await userEvent.type(labelInput, 'Renamed log')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/notifications/channels/1' && (init as RequestInit | undefined)?.method === 'PATCH')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ label: 'Renamed log' })
    })
  })
})
