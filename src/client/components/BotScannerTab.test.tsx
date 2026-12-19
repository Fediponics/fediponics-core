// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { useEffect } from 'react'
import BotScannerTab from './BotScannerTab.tsx'
import type { ScannerConfig, ScanRunResult } from './scanner/types.ts'
import { getScannerExtraSections, type ScannerExtraSectionProps } from '../lib/scannerExtraSections.tsx'
import {
  DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS,
  DEFAULT_IPQS_EMAIL_SIGNALS, DEFAULT_IPQS_IP_SIGNALS, DEFAULT_MISC_SIGNALS,
} from '../../shared/scanner-signal-configs.ts'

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
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => vi.unstubAllGlobals())

function defaultConfig(overrides: Partial<ScannerConfig> = {}): ScannerConfig {
  return {
    enabled: false,
    interval_minutes: 5,
    silence_threshold: 70,
    silence_enabled: true,
    freeze_threshold: 80,
    freeze_enabled: true,
    suspend_threshold: 90,
    suspend_enabled: false,
    reject_threshold: 90,
    reject_enabled: false,
    approve_threshold: 10,
    approve_enabled: false,
    max_account_age_days: 7,
    last_run_at: null,
    last_run_accounts_checked: 0,
    last_run_error: null,
    rate_limited_until: null,
    last_run_checked: null,
    last_run_actioned: null,
    last_run_ipqs_api_calls: null,
    last_run_ipqs_cache_hits: null,
    last_run_ipqs_error: null,
    last_run_service_errors: null,
    last_run_warnings: null,
    is_scanning: false,
    is_dry_running: false,
    timezone: null,
    suspicious_tlds_custom: null,
    not_common_provider_custom: null,
    disposable_custom: null,
    known_vps_host_keywords_custom: null,
    asn_blocklist_custom: null,
    common_tlds_custom: null,
    payment_domains_custom: null,
    commercial_domains_custom: null,
    commercial_keyword_lists: null,
    custom_keyword_groups: null,
    interval_enabled: true,
    misc_signals: DEFAULT_MISC_SIGNALS,
    ipqs_email_signals: DEFAULT_IPQS_EMAIL_SIGNALS,
    ipqs_ip_signals: DEFAULT_IPQS_IP_SIGNALS,
    username_signals: DEFAULT_USERNAME_SIGNALS,
    email_signals: DEFAULT_EMAIL_SIGNALS,
    account_signals: DEFAULT_ACCOUNT_SIGNALS,
    activity_signals: DEFAULT_ACTIVITY_SIGNALS,
    post_signals: DEFAULT_POST_SIGNALS,
    ip_signals: DEFAULT_IP_SIGNALS,
    public_scanner_profile: false,
    ephemeral_token_mode: false,
    silence_action_message: null,
    freeze_action_message: null,
    suspend_action_message: null,
    ip_reputation_vendor: 'ipqs',
    ipqs_enabled: true,
    abuseipdb_enabled: true,
    sfs_region: 'global',
    orphan_token_count: 0,
    ...overrides,
  }
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers() }
}

// Everything besides /api/scanner/run* and /api/scanner/config fails silently
// (mirrors production behavior when these optional endpoints 404/error).
function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (handlers[url]) return handlers[url]()
    return jsonResponse({}, false)
  })
}

async function renderTab(config: ScannerConfig, opts: { appRole?: 'owner' | 'admin' | 'user'; handlers?: Record<string, () => unknown> } = {}) {
  vi.stubGlobal('fetch', defaultFetch(opts.handlers))
  const utils = render(
    <MemoryRouter>
      <BotScannerTab instanceUrl="https://mastodon.example" appRole={opts.appRole ?? 'owner'} />
    </MemoryRouter>
  )
  const es = MockEventSource.instances[MockEventSource.instances.length - 1]
  act(() => {
    es.onmessage!({ data: JSON.stringify(config) } as MessageEvent<string>)
  })
  await screen.findByText('Bot Scanner')
  return utils
}

describe('BotScannerTab — loading & status', () => {
  it('shows a loading state before the SSE config arrives', () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(
      <MemoryRouter>
        <BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" />
      </MemoryRouter>
    )
    expect(screen.getByText('Loading...')).toBeInTheDocument()
  })

  it('shows Stopped when disabled and Running when enabled', async () => {
    await renderTab(defaultConfig({ enabled: false }))
    expect(screen.getByText('Stopped')).toBeInTheDocument()

    MockEventSource.instances[MockEventSource.instances.length - 1].onmessage!({
      data: JSON.stringify(defaultConfig({ enabled: true })),
    } as MessageEvent<string>)
    expect(await screen.findByText('Running')).toBeInTheDocument()
  })

  const run = { at: '2026-12-19T09:00:00.000Z', kind: 'recent' as const, trigger: 'interval' as const, ok: true, checked: 5, actioned: 0, error: null }

  it('hides Recent runs when every run succeeded; the status pill shows and hides it', async () => {
    await renderTab(defaultConfig({ enabled: true, recent_runs: [run] }))
    expect(screen.queryByText('Recent runs')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Running' }))
    expect(screen.getByText('Checked 5, actioned 0')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Running' }))
    expect(screen.queryByText('Recent runs')).not.toBeInTheDocument()
  })

  it('shows Recent runs on its own, collapsed, after a failed run', async () => {
    await renderTab(defaultConfig({ enabled: true, recent_runs: [{ ...run, ok: false, error: 'timed out' }, run] }))
    expect(screen.getByText('Recent runs')).toBeInTheDocument()
    expect(screen.queryByText('timed out')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Running' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('shows the quick start guide by default and dismisses it to localStorage', async () => {
    await renderTab(defaultConfig())
    expect(screen.getByText('Quick start')).toBeInTheDocument()
    await userEvent.click(screen.getByText('Dismiss'))
    expect(screen.queryByText('Quick start')).not.toBeInTheDocument()
    expect(localStorage.getItem('botScanner.guideSeen')).toBe('1')
  })

  it('keeps the guide dismissed on remount once seen', async () => {
    localStorage.setItem('botScanner.guideSeen', '1')
    await renderTab(defaultConfig())
    expect(screen.queryByText('Quick start')).not.toBeInTheDocument()
    expect(screen.getByText('? Quick start guide')).toBeInTheDocument()
  })
})

describe('BotScannerTab — signal focus link', () => {
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('pre-filters to the signal named in ?signal= and scrolls to it', async () => {
    window.history.replaceState(null, '', '/mastodon.example/bot_scanner?signal=emptyBio')
    await renderTab(defaultConfig())
    expect(screen.getByPlaceholderText('Filter checks…')).toHaveValue('Empty bio')
    const mark = screen.getByText('Empty bio', { selector: 'mark' })
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled())
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0]).toBe(mark)
  })

  it('scrolls to the IP "Recent abuse" row, not the same-named email one', async () => {
    window.history.replaceState(null, '', '/mastodon.example/bot_scanner?signal=ipqsIpRecentAbuse')
    await renderTab(defaultConfig(), {
      handlers: { '/api/scanner/ipqs-key': () => jsonResponse({ has_key: true, masked_key: '••••1234' }) },
    })
    expect(screen.getByPlaceholderText('Filter checks…')).toHaveValue('Recent abuse')
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled())
    const target = vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0] as HTMLElement
    expect(target).toHaveAttribute('data-signal-key', 'ipqsIpRecentAbuse')
    expect(target).toHaveTextContent('IP has recent abuse history')
  })

  it('reports no match only when no section, including extras, has the check', async () => {
    await renderTab(defaultConfig())
    await userEvent.type(screen.getByPlaceholderText('Filter checks…'), 'zzzz')
    expect(screen.getByText('No checks match "zzzz"')).toBeInTheDocument()
  })
})

describe('BotScannerTab — enable toggle', () => {
  it('toggles automatic scanning via the enable switch', async () => {
    const fetchMock = defaultFetch({ 'POST /api/scanner/config': () => jsonResponse({}) })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig({ enabled: false })) } as MessageEvent<string>)
    })
    await screen.findByText('Bot Scanner')

    await userEvent.click(screen.getByText('Automatic scanning').closest('div.flex')!.querySelector('button')!)
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/scanner/config')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ enabled: true })
    })
  })

  it("reloads the account picker when the scanner's account changes", async () => {
    await renderTab(defaultConfig({ scanner_token_id: null }))
    const fetchMock = vi.mocked(fetch)
    const tokenFetches = () => fetchMock.mock.calls.filter(([url]) => url === '/api/scanner/token').length
    const before = tokenFetches()
    const es = MockEventSource.instances[MockEventSource.instances.length - 1]

    act(() => { es.onmessage!({ data: JSON.stringify(defaultConfig({ enabled: true, scanner_token_id: 't1' })) } as MessageEvent<string>) })
    expect(tokenFetches()).toBe(before + 1)
    // Other state updates leave it alone.
    act(() => { es.onmessage!({ data: JSON.stringify(defaultConfig({ enabled: true, scanner_token_id: 't1', is_scanning: true })) } as MessageEvent<string>) })
    expect(tokenFetches()).toBe(before + 1)
  })
})

describe('BotScannerTab — threshold toggles', () => {
  it('toggles the silence/limit switch', async () => {
    await renderTab(defaultConfig())
    const label = screen.getByText('Silence/limit')
    expect(label).toHaveClass('text-orange-600')
    await userEvent.click(label.previousElementSibling as HTMLElement)
    expect(label).toHaveClass('text-gray-400')
  })

  it('shows a warning modal before enabling suspend', async () => {
    await renderTab(defaultConfig())
    const label = screen.getByText('Suspend', { selector: 'label' })
    await userEvent.click(label.previousElementSibling as HTMLElement)
    expect(screen.getByText('Enable account suspension?')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Enable suspend' }))
    expect(screen.queryByText('Enable account suspension?')).not.toBeInTheDocument()
    expect(screen.getByText('Suspend', { selector: 'label' })).toHaveClass('text-red-600')
  })

  it('cancels the suspend warning without enabling it', async () => {
    await renderTab(defaultConfig())
    const label = screen.getByText('Suspend', { selector: 'label' })
    await userEvent.click(label.previousElementSibling as HTMLElement)
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText('Enable account suspension?')).not.toBeInTheDocument()
    expect(screen.getByText('Suspend', { selector: 'label' })).toHaveClass('text-gray-400')
  })
})

describe('BotScannerTab — save settings', () => {
  it('disables Save settings when there are no unsaved changes', async () => {
    await renderTab(defaultConfig())
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled()
    expect(screen.getByText('Nothing to save - no changes made')).toBeInTheDocument()
  })

  it('enables Save settings after a change and saves via the API', async () => {
    const fetchMock = defaultFetch({ 'POST /api/scanner/config': () => jsonResponse({}) })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig()) } as MessageEvent<string>)
    })
    await screen.findByText('Bot Scanner')

    const label = screen.getByText('Freeze', { selector: 'label' })
    await userEvent.click(label.previousElementSibling as HTMLElement)
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()

    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/scanner/config' && (init as RequestInit)?.method === 'POST')
      expect(call).toBeDefined()
    })
  })

  const freezeToggle = () => screen.getByText('Freeze', { selector: 'label' }).previousElementSibling as HTMLElement
  const postedConfig = (fetchMock: ReturnType<typeof vi.fn>) => {
    const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/scanner/config' && (init as RequestInit)?.method === 'POST')
    return call && JSON.parse((call[1] as RequestInit).body as string)
  }

  it('shows what the server stored once the save answers, with nothing left to save', async () => {
    // The server moves silence clear of the now-off freeze step, as normalization can.
    const stored = defaultConfig({ freeze_enabled: false, silence_threshold: 72 })
    const fetchMock = defaultFetch({ 'POST /api/scanner/config': () => jsonResponse({ ok: true, config: stored }) })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => { MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig()) } as MessageEvent<string>) })
    await screen.findByText('Bot Scanner')

    await userEvent.click(freezeToggle())
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))

    expect(await screen.findByText('Nothing to save - no changes made')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled()
    expect(postedConfig(fetchMock)).toMatchObject({ freeze_enabled: false, silence_threshold: 70 })
    expect(freezeToggle().className).toContain('bg-gray-200')
  })

  it('shows the missing-permission banner when the save is refused, and keeps the edit', async () => {
    await renderTab(defaultConfig(), {
      handlers: {
        'POST /api/scanner/config': () => ({
          ok: false, status: 403, headers: new Headers(),
          json: async () => ({ code: 'missing_admin_write_scope', error: 'The scanner account needs admin write access.' }),
        }),
      },
    })
    await userEvent.click(freezeToggle())
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))

    expect(await screen.findByText('The scanner account needs admin write access.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Grant write access/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()
    expect(freezeToggle().className).toContain('bg-gray-200')
  })

  it('dry runs the unsaved changes when asked, posting what Save would', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => { MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig()) } as MessageEvent<string>) })
    await screen.findByText('Bot Scanner')

    await userEvent.click(freezeToggle())
    await userEvent.click(screen.getByRole('radio', { name: 'Unsaved changes' }))
    await userEvent.click(screen.getByRole('button', { name: '🧪 Dry run' }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/scanner/preview?'))).toBe(true))
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).startsWith('/api/scanner/preview?'))!
    expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({ freeze_enabled: false, silence_enabled: true })
  })

  it('keeps the edit when a scan update arrives mid-save and the save then fails', async () => {
    let fail!: (err: Error) => void
    await renderTab(defaultConfig(), { handlers: { 'POST /api/scanner/config': () => new Promise((_, reject) => { fail = reject }) } })
    const freeze = () => screen.getByText('Freeze', { selector: 'label' }).previousElementSibling as HTMLElement
    await userEvent.click(freeze())
    expect(freeze().className).toContain('bg-gray-200')

    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify({ is_scanning: true }) } as MessageEvent<string>)
    })
    await act(async () => { fail(new TypeError('Failed to fetch')) })

    expect(await screen.findByText(/Couldn't reach the server/)).toBeInTheDocument()
    expect(freeze().className).toContain('bg-gray-200')
  })

  it('finishes saving when an extra section save throws', async () => {
    function Extra({ register }: ScannerExtraSectionProps) {
      useEffect(() => {
        register({ isDirty: true, save: () => Promise.reject(new TypeError('Failed to fetch')) })
        return () => register(null)
      }, [register])
      return null
    }
    const sections = getScannerExtraSections()
    sections.push(Extra)
    try {
      await renderTab(defaultConfig(), { handlers: { 'POST /api/scanner/config': () => jsonResponse({}) } })
      await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
      expect(await screen.findByText(/Some settings failed to save/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()
    } finally {
      sections.splice(sections.indexOf(Extra), 1)
    }
  })

  it('stays loading until a full config arrives', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify({ is_scanning: true }) } as MessageEvent<string>)
    })
    expect(screen.getByText('Loading...')).toBeInTheDocument()
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig()) } as MessageEvent<string>)
    })
    expect(await screen.findByText('Bot Scanner')).toBeInTheDocument()
  })

  it('says so when the save cannot reach the server, and keeps the edit', async () => {
    await renderTab(defaultConfig(), { handlers: { 'POST /api/scanner/config': () => Promise.reject(new TypeError('Failed to fetch')) } })
    const label = screen.getByText('Freeze', { selector: 'label' })
    await userEvent.click(label.previousElementSibling as HTMLElement)

    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))

    expect(await screen.findByText(/Couldn't reach the server/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()
    // A later scanner update doesn't take the unsaved edit away.
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify({ is_scanning: true }) } as MessageEvent<string>)
    })
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()
  })
})

describe('BotScannerTab — extra sections', () => {
  it("joins a section's unsaved edits to the shared Save button, and saves them with it", async () => {
    const save = vi.fn(async () => true)
    let registers = 0
    function Extra({ register }: ScannerExtraSectionProps) {
      useEffect(() => {
        registers++
        register({ isDirty: true, save })
        return () => register(null)
      }, [register])
      return <p>Extra section</p>
    }
    const sections = getScannerExtraSections()
    sections.push(Extra)
    try {
      await renderTab(defaultConfig(), { handlers: { 'POST /api/scanner/config': () => jsonResponse({}) } })
      expect(await screen.findByText('Extra section')).toBeInTheDocument()
      const button = screen.getByRole('button', { name: 'Save settings' })
      expect(button).toBeEnabled()

      await userEvent.click(button)
      await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
      // `register` keeps its identity across re-renders, so the section registers once.
      expect(registers).toBe(1)
    } finally {
      sections.splice(sections.indexOf(Extra), 1)
    }
  })
})

describe('BotScannerTab — reject pending', () => {
  const registrations = (r: { enabled: boolean; approval_required: boolean }) =>
    ({ '/api/v2/instance': () => jsonResponse({ registrations: r }) })
  const toggle = () => screen.getByText('Reject', { selector: 'label' }).previousElementSibling as HTMLElement

  it('hides the pending group when sign-ups need no approval', async () => {
    await renderTab(defaultConfig(), { handlers: registrations({ enabled: true, approval_required: false }) })
    await waitFor(() => expect(screen.queryByText('Awaiting approval')).not.toBeInTheDocument())
    expect(screen.queryByText('Reject', { selector: 'label' })).not.toBeInTheDocument()
    expect(screen.queryByText('All accounts')).not.toBeInTheDocument()
    expect(screen.getByText('Silence/limit', { selector: 'label' })).toBeInTheDocument()
  })

  it('keeps the pending group when sign-ups are closed, since invitees can need approval', async () => {
    await renderTab(defaultConfig(), { handlers: registrations({ enabled: false, approval_required: false }) })
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.getByText('Awaiting approval')).toBeInTheDocument()
    expect(toggle()).toHaveAttribute('aria-disabled', 'false')
  })

  it('warns when an approved account would run straight into an enabled action', async () => {
    await renderTab(defaultConfig({ approve_enabled: true, approve_threshold: 40, silence_enabled: true, silence_threshold: 30 }))
    expect(screen.getByText(/approved at 30–40 is then limited straight away/)).toBeInTheDocument()
  })

  it('shows the pending group while the mode is unknown', async () => {
    await renderTab(defaultConfig())
    expect(screen.getByText('Awaiting approval')).toBeInTheDocument()
    expect(toggle()).toHaveAttribute('aria-disabled', 'false')
  })

  it('keeps a rule that is on reachable, so it can be turned off, and explains the other', async () => {
    await renderTab(defaultConfig({ reject_enabled: true }), { handlers: registrations({ enabled: true, approval_required: false }) })
    await waitFor(() => expect(screen.getByText('Approve', { selector: 'label' }).previousElementSibling).toHaveAttribute('aria-disabled', 'true'))
    await userEvent.click(screen.getByText('Approve', { selector: 'label' }).previousElementSibling as HTMLElement)
    expect(screen.getByText('Approve needs sign-up approvals')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Got it' }))
    // Turning the last rule off hides the group, and Save carries the change.
    await userEvent.click(toggle())
    expect(screen.queryByText('Awaiting approval')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()
  })

  it('turns on after the warning, shows both lines and saves the setting', async () => {
    const handlers = { ...registrations({ enabled: true, approval_required: true }), 'POST /api/scanner/config': () => jsonResponse({}) }
    await renderTab(defaultConfig(), { handlers })
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-disabled', 'false'))
    await userEvent.click(toggle())
    expect(screen.getByText('All accounts')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Enable reject' }))
    expect(screen.getByText('Rejected at or above this score; below it, left in the queue for a moderator.')).toBeInTheDocument()
    expect(screen.getByText('Approved')).toBeInTheDocument()
    expect(screen.queryByText('All accounts')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    const fetchMock = vi.mocked(fetch)
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/scanner/config' && (init as RequestInit)?.method === 'POST')
      expect(JSON.parse((call![1] as RequestInit).body as string)).toMatchObject({ reject_enabled: true, reject_threshold: 90 })
    })
  })

  it('turns approve on after its own warning and saves it, default score 10', async () => {
    const handlers = { ...registrations({ enabled: true, approval_required: true }), 'POST /api/scanner/config': () => jsonResponse({}) }
    await renderTab(defaultConfig(), { handlers })
    const approveToggle = () => screen.getByText('Approve', { selector: 'label' }).previousElementSibling as HTMLElement
    await waitFor(() => expect(approveToggle()).toHaveAttribute('aria-disabled', 'false'))
    await userEvent.click(approveToggle())
    await userEvent.click(screen.getByRole('button', { name: 'Enable approve' }))
    expect(screen.getByText('Approved at or below this score; above it, left in the queue for a moderator.')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    const fetchMock = vi.mocked(fetch)
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/scanner/config' && (init as RequestInit)?.method === 'POST')
      expect(JSON.parse((call![1] as RequestInit).body as string)).toMatchObject({ approve_enabled: true, approve_threshold: 10, reject_enabled: false })
    })
  })

  it('keeps the approved toggles but drops its slider when reject is the only action on', async () => {
    await renderTab(defaultConfig({ reject_enabled: true, silence_enabled: false, freeze_enabled: false }))
    expect(screen.getByText('All off: approved accounts are left alone.')).toBeInTheDocument()
    expect(screen.getByText('Silence/limit', { selector: 'label' })).toBeInTheDocument()
    expect(screen.getAllByText('No action')).toHaveLength(1)
  })
})

describe('BotScannerTab — run now / dry run', () => {
  it('runs a scan and disables Run now while scanning', async () => {
    let resolveRun!: (v: unknown) => void
    const fetchMock = defaultFetch({
      'POST /api/scanner/run': () => new Promise((resolve) => { resolveRun = resolve }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig()) } as MessageEvent<string>)
    })
    await screen.findByText('Bot Scanner')

    await userEvent.click(screen.getByRole('button', { name: '▶ Run now' }))
    expect(screen.getByRole('button', { name: '⏳ Scanning…' })).toBeDisabled()

    resolveRun(jsonResponse({ checked: 5, actioned: 1, dry_run: false, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0 } satisfies ScanRunResult))
    await waitFor(() => expect(screen.getByRole('button', { name: '▶ Run now' })).toBeEnabled())
  })

  it('shows a run error banner and clears it', async () => {
    const fetchMock = defaultFetch({ 'POST /api/scanner/run': () => jsonResponse({ error: 'rate limited' }, false) })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig()) } as MessageEvent<string>)
    })
    await screen.findByText('Bot Scanner')

    await userEvent.click(screen.getByRole('button', { name: '▶ Run now' }))
    expect(await screen.findByText('rate limited')).toBeInTheDocument()
    await userEvent.click(screen.getByText('✕'))
    expect(screen.queryByText('rate limited')).not.toBeInTheDocument()
  })

  it('runs a dry run and shows the result panel', async () => {
    const fetchMock = defaultFetch({
      'POST /api/scanner/run?dry_run=true&scope=recent': () => jsonResponse({
        checked: 3, actioned: 0, dry_run: true, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0,
      } satisfies ScanRunResult),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig()) } as MessageEvent<string>)
    })
    await screen.findByText('Bot Scanner')

    expect(screen.getByText(/Scores the 80 newest accounts inside the max-age window/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '🧪 Dry run' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/scanner/run?dry_run=true&scope=recent', expect.objectContaining({ method: 'POST' })))
  })

  it('dry runs just the pending accounts from the advanced options', async () => {
    const fetchMock = defaultFetch({
      'POST /api/scanner/run?dry_run=true&scope=pending': () => jsonResponse({
        checked: 1, actioned: 0, dry_run: true, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0,
      } satisfies ScanRunResult),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig()) } as MessageEvent<string>)
    })
    await screen.findByText('Bot Scanner')

    await userEvent.click(screen.getByRole('button', { name: /Advanced options/ }))
    await userEvent.click(screen.getByRole('radio', { name: 'Pending approval' }))
    await userEvent.click(screen.getByRole('button', { name: '🧪 Dry run' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/scanner/run?dry_run=true&scope=pending', expect.objectContaining({ method: 'POST' })))
  })

  it('narrows the dry run to accounts matching the search box', async () => {
    const fetchMock = defaultFetch({
      'POST /api/scanner/run?dry_run=true&scope=recent&match=203.0.113.0%2F24': () => jsonResponse({
        checked: 1, actioned: 0, dry_run: true, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0,
      } satisfies ScanRunResult),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig()) } as MessageEvent<string>)
    })
    await screen.findByText('Bot Scanner')

    expect(screen.queryByLabelText('Narrow to')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Advanced options/ }))
    await userEvent.type(screen.getByLabelText('Narrow to'), '203.0.113.0/24')
    expect(screen.getByText(/Scores the 80 newest accounts with an IP in 203\.0\.113\.0\/24, of any age/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '🧪 Dry run' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/scanner/run?dry_run=true&scope=recent&match=203.0.113.0%2F24', expect.objectContaining({ method: 'POST' })))

    // Hiding the advanced options drops the filter.
    await userEvent.click(screen.getByRole('button', { name: /Hide advanced options/ }))
    expect(screen.queryByLabelText('Narrow to')).not.toBeInTheDocument()
    expect(screen.getByText(/Scores the 80 newest accounts inside the max-age window/)).toBeInTheDocument()
  })

  it('disables the dry run button while a filter is invalid', async () => {
    await renderTab(defaultConfig())
    await userEvent.click(screen.getByRole('button', { name: /Advanced options/ }))
    await userEvent.type(screen.getByLabelText('Narrow to'), '10.0.0.0/33')
    expect(screen.getByRole('alert')).toHaveTextContent('Not a valid IP address or CIDR range')
    expect(screen.getByRole('button', { name: '🧪 Dry run' })).toBeDisabled()
    await userEvent.clear(screen.getByLabelText('Narrow to'))
    expect(screen.getByRole('button', { name: '🧪 Dry run' })).toBeEnabled()
  })

  it('still allows a handles dry run while a scan is in progress', async () => {
    await renderTab({ ...defaultConfig(), is_scanning: true })
    expect(screen.getByRole('button', { name: '🧪 Dry run' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: /Advanced options/ }))
    await userEvent.click(screen.getByRole('radio', { name: 'Specific handles' }))
    await userEvent.type(screen.getByPlaceholderText(/alice, bob/), 'alice')
    expect(screen.getByRole('button', { name: '🧪 Dry run' })).toBeEnabled()
  })

  it('names the time zone signup days are read in', async () => {
    await renderTab({ ...defaultConfig(), timezone: 'Europe/Berlin' })
    await userEvent.click(screen.getByRole('button', { name: /Advanced options/ }))
    await userEvent.type(screen.getByLabelText('Signed up from'), '2026-11-01')
    expect(screen.getByText('Days in Europe/Berlin')).toBeInTheDocument()
  })

  it('disables the dry run button in handles mode until handles are entered', async () => {
    await renderTab(defaultConfig())
    await userEvent.click(screen.getByRole('button', { name: /Advanced options/ }))
    await userEvent.click(screen.getByRole('radio', { name: 'Specific handles' }))
    expect(screen.getByRole('button', { name: '🧪 Dry run' })).toBeDisabled()
    await userEvent.type(screen.getByPlaceholderText(/alice, bob/), 'alice')
    expect(screen.getByRole('button', { name: '🧪 Dry run' })).toBeEnabled()
  })
})

describe('BotScannerTab — action messages', () => {
  it('expands the action messages section', async () => {
    await renderTab(defaultConfig())
    expect(screen.queryByText(/Edit the text to customize/)).not.toBeInTheDocument()
    await userEvent.click(screen.getByText('Action messages'))
    expect(screen.getByText(/Edit the text to customize/)).toBeInTheDocument()
  })
})

describe('BotScannerTab — scan alerts', () => {
  it('shows and clears the last run error banner', async () => {
    const fetchMock = defaultFetch({ 'POST /api/scanner/clear-alerts': () => jsonResponse({}) })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig({ last_run_error: 'boom' })) } as MessageEvent<string>)
    })
    await screen.findByText('Bot Scanner')
    expect(screen.getByText('boom')).toBeInTheDocument()

    await userEvent.click(screen.getByText('✕ Clear'))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/scanner/clear-alerts', expect.objectContaining({ method: 'POST' })))
  })
})

describe('BotScannerTab — share settings', () => {
  it('shows a view link once the public profile toggle is on', async () => {
    await renderTab(defaultConfig({ public_scanner_profile: true }))
    const link = screen.getByRole('link', { name: 'view →' })
    expect(link).toHaveAttribute('href', '/scanner/mastodon.example')
  })

  it('hides the view link when the public profile toggle is off', async () => {
    await renderTab(defaultConfig({ public_scanner_profile: false }))
    expect(screen.queryByRole('link', { name: 'view →' })).not.toBeInTheDocument()
  })
})

describe('BotScannerTab — rate limit banner', () => {
  it('shows the paused banner while rate_limited_until is in the future', async () => {
    await renderTab(defaultConfig({ rate_limited_until: new Date(Date.now() + 60 * 60 * 1000).toISOString() }))
    expect(screen.getByText('Scanner paused — rate limit')).toBeInTheDocument()
  })

  it('does not show the paused banner once rate_limited_until is in the past', async () => {
    await renderTab(defaultConfig({ rate_limited_until: new Date(Date.now() - 60 * 1000).toISOString() }))
    expect(screen.queryByText('Scanner paused — rate limit')).not.toBeInTheDocument()
  })

  it('suppresses the scanner-error alert while rate limited (the rate-limit banner speaks for it)', async () => {
    await renderTab(defaultConfig({ last_run_error: 'boom', rate_limited_until: new Date(Date.now() + 60 * 60 * 1000).toISOString() }))
    expect(screen.queryByText(/Scanner error:/)).not.toBeInTheDocument()
  })

  it('clears the paused banner on its own when the pause ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { unmount } = await renderTab(defaultConfig({ last_run_error: 'boom', rate_limited_until: new Date(Date.now() + 60_000).toISOString() }))
      expect(screen.getByText('Scanner paused — rate limit')).toBeInTheDocument()
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
      expect(screen.queryByText('Scanner paused — rate limit')).not.toBeInTheDocument()
      expect(screen.getByText(/Scanner error:/)).toBeInTheDocument()
      unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('BotScannerTab — scan alerts (service errors & warnings)', () => {
  it('lists service errors and warnings from the last run', async () => {
    await renderTab(defaultConfig({
      last_run_service_errors: ['IPQS unreachable'],
      last_run_warnings: ['Scan truncated at 500 accounts'],
    }))
    expect(screen.getByText('IPQS unreachable')).toBeInTheDocument()
    expect(screen.getByText('Scan truncated at 500 accounts')).toBeInTheDocument()
  })

  it('does not render the alerts panel when there are no errors or warnings', async () => {
    await renderTab(defaultConfig())
    expect(screen.queryByText('✕ Clear')).not.toBeInTheDocument()
  })
})

describe('BotScannerTab — orphan token banner', () => {
  it('shows the orphan token banner when stale tokens exist and clears them via the API', async () => {
    const fetchMock = defaultFetch({ 'POST /api/scanner/clear-orphan-tokens': () => jsonResponse({}) })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({
        data: JSON.stringify(defaultConfig({ orphan_token_count: 2, ephemeral_token_mode: true })),
      } as MessageEvent<string>)
    })
    await screen.findByText('Bot Scanner')

    expect(screen.getByText('2 stored tokens from prior sessions detected')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/scanner/clear-orphan-tokens', expect.objectContaining({ method: 'POST' })))
  })

  it('renders no banner when orphan_token_count is 0', async () => {
    await renderTab(defaultConfig({ orphan_token_count: 0 }))
    expect(screen.queryByText(/stored token.* from prior sessions detected/)).not.toBeInTheDocument()
  })
})

describe('BotScannerTab — ephemeral token mode', () => {
  it('disables the automatic-scanning toggle with an explanatory title', async () => {
    await renderTab(defaultConfig({ ephemeral_token_mode: true }))
    const toggle = screen.getByText('Automatic scanning').closest('div.flex')!.querySelector('button')!
    expect(toggle).toBeDisabled()
    expect(toggle).toHaveAttribute('title', 'Disabled in ephemeral mode — see below')
  })
})

describe('BotScannerTab — dry run handles', () => {
  it('submits the entered handles to /api/scanner/run-handles and shows the result', async () => {
    const fetchMock = defaultFetch({
      'POST /api/scanner/run-handles': () => jsonResponse({
        checked: 1, actioned: 0, dry_run: true, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0,
      } satisfies ScanRunResult),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><BotScannerTab instanceUrl="https://mastodon.example" appRole="owner" /></MemoryRouter>)
    act(() => {
      MockEventSource.instances[0].onmessage!({ data: JSON.stringify(defaultConfig()) } as MessageEvent<string>)
    })
    await screen.findByText('Bot Scanner')

    await userEvent.click(screen.getByRole('button', { name: /Advanced options/ }))
    await userEvent.click(screen.getByRole('radio', { name: 'Specific handles' }))
    await userEvent.type(screen.getByPlaceholderText(/alice, bob/), 'alice, bob')
    await userEvent.click(screen.getByRole('button', { name: '🧪 Dry run' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/scanner/run-handles')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string).handles).toEqual(['alice', 'bob'])
    })
  })
})
