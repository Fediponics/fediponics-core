// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import ScannerActionsTab from './ScannerActionsTab.tsx'
import type { ScannerActionEntry } from '../../shared/scanner-action-types.ts'

afterEach(() => vi.unstubAllGlobals())

function entry(overrides: Partial<ScannerActionEntry> = {}): ScannerActionEntry {
  return {
    id: 1,
    instance_id: '1',
    instance_url: 'https://mastodon.example.com',
    account_id: '123',
    action: 'silenced',
    source: 'scanner',
    trigger: null,
    username: 'alice',
    score: 55,
    raw_score: 55,
    scan_ip_country: null,
    scan_reasons: null,
    scan_signals: null,
    before_state: null,
    action_thresholds: null,
    actor_username: null,
    actioned_at: 1700000000,
    dns_data: null,
    ip_reputation_data: null,
    email_reputation_data: null,
    ...overrides,
  }
}

function mockActions(entries: ScannerActionEntry[], total: number, ok = true) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok,
    statusText: 'error',
    json: async () => ({ entries, total }),
  }))
}

function renderTab() {
  return render(
    <MemoryRouter>
      <ScannerActionsTab />
    </MemoryRouter>
  )
}

describe('ScannerActionsTab — loading, error, empty', () => {
  it('shows a loading state before entries resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    renderTab()
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('shows an error message on a failed request', async () => {
    mockActions([], 0, false)
    renderTab()
    expect(await screen.findByText('error')).toBeInTheDocument()
  })

  it('shows the empty state when there are no actions', async () => {
    mockActions([], 0)
    renderTab()
    expect(await screen.findByText('No actions recorded yet')).toBeInTheDocument()
  })
})

describe('ScannerActionsTab — rows', () => {
  it('renders a username link, action, and score', async () => {
    mockActions([entry({ username: 'alice', action: 'silenced', score: 55 })], 1)
    renderTab()
    expect(await screen.findByRole('link', { name: '@alice' })).toHaveAttribute('href', '/mastodon.example.com/accounts/123')
    expect(screen.getByText('Silence/Limit')).toBeInTheDocument()
    expect(screen.getByText('55')).toBeInTheDocument()
  })

  it('shows the raw account id when username is absent', async () => {
    mockActions([entry({ username: null, account_id: '999' })], 1)
    renderTab()
    expect(await screen.findByText('999')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('labels scanner-sourced actions as "scanner"', async () => {
    mockActions([entry({ source: 'scanner' })], 1)
    renderTab()
    expect(await screen.findByText('scanner')).toBeInTheDocument()
  })

  it('labels admin actions by actor username when present', async () => {
    mockActions([entry({ source: 'admin', actor_username: 'moderator1' })], 1)
    renderTab()
    expect(await screen.findByText('@moderator1')).toBeInTheDocument()
  })

  it('falls back to "admin" when there is no actor username', async () => {
    mockActions([entry({ source: 'admin', actor_username: null })], 1)
    renderTab()
    expect(await screen.findByText('admin')).toBeInTheDocument()
  })

  it('shows a dash instead of a score badge when score is null', async () => {
    mockActions([entry({ score: null })], 1)
    renderTab()
    await screen.findByText('@alice')
    expect(screen.getByText('—')).toBeInTheDocument()
  })
})

describe('ScannerActionsTab — expandable details', () => {
  it('is not clickable/expandable when there are no details', async () => {
    mockActions([entry()], 1)
    renderTab()
    await screen.findByText('@alice')
    expect(screen.queryByText('▸')).not.toBeInTheDocument()
  })

  it('expands to show reasons, thresholds, and before-state', async () => {
    mockActions([entry({
      scan_reasons: ['Disposable email domain'],
      action_thresholds: { silence: 40, freeze: 60, suspend: 80 },
      before_state: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
    })], 1)
    renderTab()
    await screen.findByText('@alice')

    expect(screen.queryByText('Disposable email domain')).not.toBeInTheDocument()
    await userEvent.click(screen.getByText('Silence/Limit'))
    expect(screen.getByText('Disposable email domain')).toBeInTheDocument()
    expect(screen.getByText('40')).toBeInTheDocument()
    expect(screen.getByText('60')).toBeInTheDocument()
    expect(screen.getByText('80')).toBeInTheDocument()
  })

  it('shows an IP reputation card when the action has vendor data', async () => {
    mockActions([entry({
      ip_reputation_data: {
        vendor: 'abuseipdb', fraud_score: 90, proxy: false, vpn: false, tor: false,
        bot_status: false, recent_abuse: true, country_code: 'DE', isp: null, domain: null,
      },
    })], 1)
    renderTab()
    await screen.findByText('@alice')
    await userEvent.click(screen.getByText('Silence/Limit'))
    expect(screen.getByText('AbuseIPDB IP reputation')).toBeInTheDocument()
  })

  it('shows raw score and ip country when raw_score differs from score', async () => {
    mockActions([entry({ score: 55, raw_score: 90, scan_ip_country: 'US' })], 1)
    renderTab()
    await screen.findByText('@alice')
    await userEvent.click(screen.getByText('Silence/Limit'))
    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && /ip country/.test(el.textContent ?? '') && /US/.test(el.textContent ?? ''))).toBeInTheDocument()
    expect(screen.getByText('90')).toBeInTheDocument()
  })
})

describe('ScannerActionsTab — pagination', () => {
  it('hides pagination controls when there is only one page', async () => {
    mockActions([entry()], 1)
    renderTab()
    await screen.findByText('@alice')
    expect(screen.queryByText(/Page \d+ of \d+/)).not.toBeInTheDocument()
  })

  it('shows page info and disables Previous on the first page', async () => {
    mockActions(Array.from({ length: 50 }, (_, i) => entry({ id: i + 1, account_id: String(i + 1) })), 120)
    renderTab()
    expect(await screen.findByText('Page 1 of 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '« First' })).not.toBeInTheDocument()
  })

  it('advances to the next page and refetches with the new offset', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: [entry()], total: 120 }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: [entry({ id: 2 })], total: 120 }) })
    vi.stubGlobal('fetch', fetchMock)
    renderTab()
    await screen.findByText('Page 1 of 3')

    await userEvent.click(screen.getByRole('button', { name: 'Next' }))

    await waitFor(() => expect(screen.getByText('Page 2 of 3')).toBeInTheDocument())
    expect(fetchMock.mock.calls[1][0]).toContain('offset=50')
    expect(screen.getByRole('button', { name: '« First' })).toBeInTheDocument()
  })
})
