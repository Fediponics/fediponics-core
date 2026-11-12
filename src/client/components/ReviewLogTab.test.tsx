// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import ReviewLogTab from './ReviewLogTab.tsx'
import { invalidateWarningPresets } from '../lib/warningPresets.ts'
import type { AccountScanResult } from './scanner/types.ts'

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
  localStorage.clear()
})
afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function scanResult(overrides: Partial<AccountScanResult> = {}): AccountScanResult {
  return {
    instance_id: '1',
    account_id: '111',
    scan_run_id: 1,
    username: 'alice',
    score: 42,
    raw_score: 42,
    reasons: ['suspicious tld'],
    predicted_action: 'none',
    did_action: false,
    account_status: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
    scanned_at: 1700000000,
    scan_ip_country: null,
    invite_request: null,
    dns: null,
    ip_reputation: null,
    email_reputation: null,
    ...overrides,
  }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (handlers[url]) return handlers[url]()
    if (url === '/api/scanner/scan-results') return jsonResponse([])
    if (url.startsWith('/api/admin/accounts?local=true')) return jsonResponse({ data: [] })
    return jsonResponse({}, false)
  })
}

function renderTab() {
  return render(
    <MemoryRouter>
      <ReviewLogTab instanceUrl="https://mastodon.example" />
    </MemoryRouter>
  )
}

describe('ReviewLogTab — loading & empty state', () => {
  it('shows a loading state before results resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    renderTab()
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('shows an error message when the request fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/scanner/scan-results': () => jsonResponse(null, false) }))
    renderTab()
    expect(await screen.findByText('Failed to load scan results.')).toBeInTheDocument()
  })

  it('shows an explanatory empty state when there is nothing to review', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    renderTab()
    expect(await screen.findByText('No accounts to review')).toBeInTheDocument()
    expect(screen.getByText('How Review Log works')).toBeInTheDocument()
  })
})

describe('ReviewLogTab — listing results', () => {
  it('renders a row and excludes already-actioned accounts', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/scanner/scan-results': () => jsonResponse([scanResult(), scanResult({ account_id: '222', username: 'actioned', predicted_action: 'suspended' })]),
    }))
    renderTab()
    expect(await screen.findByText('@alice')).toBeInTheDocument()
    expect(screen.queryByText('@actioned')).not.toBeInTheDocument()
  })

  it('expands a row to show reasons and actions', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/scanner/scan-results': () => jsonResponse([scanResult()]),
    }))
    renderTab()
    await screen.findByText('@alice')

    await userEvent.click(screen.getByText('@alice'))
    expect(screen.getByText('suspicious tld')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Silence' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Suspend' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View full account profile →' })).toHaveAttribute(
      'href', '/mastodon.example/accounts/111',
    )
  })

  it('shows Approve/Reject only for unapproved accounts', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/scanner/scan-results': () => jsonResponse([scanResult({
        account_status: { suspended: false, silenced: false, disabled: false, approved: false, confirmed: false },
      })]),
    }))
    renderTab()
    await screen.findByText('@alice')
    await userEvent.click(screen.getByText('@alice'))
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument()
  })
})

describe('ReviewLogTab — actions', () => {
  it('suspends an account, removes it from the list, and navigates', async () => {
    const fetchMock = defaultFetch({
      'GET /api/scanner/scan-results': () => jsonResponse([scanResult()]),
      'POST /api/admin/accounts/111/action': () => jsonResponse({}),
      'DELETE /api/scanner/scan-results/111': () => jsonResponse({ ok: true, removed: true }),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('@alice')
    await userEvent.click(screen.getByText('@alice'))

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.click(screen.getByRole('button', { name: 'Suspend account' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/admin/accounts/111/action')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ type: 'suspend', username: 'alice', send_email_notification: true })
    })
    await waitFor(() => expect(screen.queryByText('@alice')).not.toBeInTheDocument())
  })

  it('reloads the list when removing a row fails on the server', async () => {
    const pending = scanResult({ account_status: { suspended: false, silenced: false, disabled: false, approved: false, confirmed: true } })
    const fetchMock = defaultFetch({
      'GET /api/scanner/scan-results': () => jsonResponse([pending]),
      'POST /api/admin/accounts/111/reject': () => jsonResponse({}),
      'DELETE /api/scanner/scan-results/111': () => jsonResponse({ error: 'boom' }, false),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('@alice')
    await userEvent.click(screen.getByText('@alice'))

    await userEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await userEvent.click(screen.getByRole('button', { name: 'Reject signup' }))
    await waitFor(() =>
      expect(fetchMock.mock.calls.filter(([url, init]) => url === '/api/scanner/scan-results' && !init?.method).length).toBe(2))
    expect(await screen.findByText('@alice')).toBeInTheDocument()
  })

  it('does not act when the confirmation is cancelled', async () => {
    const fetchMock = defaultFetch({ 'GET /api/scanner/scan-results': () => jsonResponse([scanResult()]) })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('@alice')
    await userEvent.click(screen.getByText('@alice'))

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/admin/accounts/111/action')).toBe(false)
    expect(screen.getByText('@alice')).toBeInTheDocument()
  })

  it("fills a preset's {display_name} from the live account data", async () => {
    invalidateWarningPresets()
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/scanner/scan-results': () => jsonResponse([scanResult()]),
      'GET /api/admin/accounts?local=true&order=new&limit=80': () => jsonResponse({ data: [{ id: '111', account: { display_name: 'Alice A.' } }] }),
      'GET /api/warning-presets': () => jsonResponse({ presets: [{ id: 1, title: 'Hi', text: 'Hi {display_name}' }] }),
    }))
    renderTab()
    await userEvent.click(await screen.findByText('@alice'))

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Warning preset' }), 'Hi')
    expect(screen.getByRole('textbox', { name: /Custom warning/ })).toHaveValue('Hi Alice A.')
  })
})

describe('ReviewLogTab — sorting', () => {
  it('sorts by score when the Score sort button is clicked', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/scanner/scan-results': () => jsonResponse([
        scanResult({ account_id: '1', username: 'low', score: 10 }),
        scanResult({ account_id: '2', username: 'high', score: 90 }),
      ]),
    }))
    renderTab()
    await screen.findByText('@low')

    await userEvent.click(screen.getByRole('button', { name: /Score/ }))
    const rows = screen.getAllByText(/^@(low|high)$/).map((el) => el.textContent)
    expect(rows[0]).toBe('@high')
  })
})

describe('ReviewLogTab — live SSE updates', () => {
  it('reloads results when a new scan completes', async () => {
    const fetchMock = defaultFetch({
      'GET /api/scanner/scan-results': vi.fn()
        .mockResolvedValueOnce(jsonResponse([]))
        .mockResolvedValueOnce(jsonResponse([scanResult()])),
    })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('No accounts to review')

    act(() => {
      MockEventSource.instances[0].onmessage!({
        data: JSON.stringify({ last_run_at: '2024-06-01T00:00:00Z', last_run_ipqs_api_calls: 3, last_run_ipqs_cache_hits: 7 }),
      } as MessageEvent<string>)
    })

    expect(await screen.findByText('@alice')).toBeInTheDocument()
    expect(screen.getByText('IPQS calls: 3 API / 7 cached')).toBeInTheDocument()
  })
})
