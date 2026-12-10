// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ScanResultPanel } from './ScanResultPanel.tsx'
import type { ScanRunResult, ScanEntry } from './types.ts'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => localStorage.clear())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function entry(overrides: Partial<ScanEntry> = {}): ScanEntry {
  return {
    account_id: 'a1',
    username: 'suspicious1',
    email: 'suspicious1@example.com',
    score: 75,
    reasons: ['disposable email domain', 'no avatar set'],
    predicted_action: 'silenced',
    account_status: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
    created_at: '2024-01-01T00:00:00Z',
    domain: null,
    ip: '1.2.3.4',
    ip_country_code: 'US',
    ips: [{ ip: '1.2.3.4', used_at: '2024-01-01T00:00:00Z' }],
    invite_request: null,
    display_name: 'Suspicious One',
    bio: '<p>hello</p>',
    avatar: 'https://mastodon.example/missing.png',
    header: 'https://mastodon.example/missing.png',
    bot: false,
    profile_fields: [],
    followers_count: 1,
    following_count: 2,
    statuses_count: 3,
    last_status_at: null,
    dns: null,
    ip_reputation: null,
    email_reputation: null,
    ...overrides,
  }
}

function result(overrides: Partial<ScanRunResult> = {}): ScanRunResult {
  return {
    checked: 10,
    actioned: 0,
    dry_run: true,
    preview: [entry()],
    ipqs_api_calls: 0,
    ipqs_cache_hits: 0,
    scores_ref: 'run-1',
    ...overrides,
  }
}

function renderPanel(props: Partial<Parameters<typeof ScanResultPanel>[0]> = {}) {
  const onDismiss = props.onDismiss ?? vi.fn()
  return {
    onDismiss,
    ...render(
      <ScanResultPanel
        lastResult={props.lastResult ?? result()}
        instanceUrl={props.instanceUrl ?? 'https://mastodon.example'}
        onDismiss={onDismiss}
        onActionTaken={props.onActionTaken}
        onAccountRejected={props.onAccountRejected}
      />
    ),
  }
}

describe('ScanResultPanel — header', () => {
  it('shows the dry-run banner and dismiss button', () => {
    vi.stubGlobal('fetch', vi.fn())
    const { onDismiss } = renderPanel({ lastResult: result({ dry_run: true }) })
    expect(screen.getByText('🧪 Dry Run Preview')).toBeInTheDocument()
    expect(screen.getByText('No changes were made.')).toBeInTheDocument()
    screen.getByText('✕ Dismiss').click()
    expect(onDismiss).toHaveBeenCalled()
  })

  it('shows the completed-scan banner with actioned count', () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({ lastResult: result({ dry_run: false, actioned: 3 }) })
    expect(screen.getByText('✓ Scan Complete')).toBeInTheDocument()
    expect(screen.getByText('3 accounts actioned.')).toBeInTheDocument()
  })

  it('shows the checked count and IPQS call stats', () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({ lastResult: result({ checked: 42, ipqs_api_calls: 5, ipqs_cache_hits: 7 }) })
    expect(screen.getByText('42 accounts checked')).toBeInTheDocument()
    expect(screen.getByText('IPQS calls: 5 API / 7 cached')).toBeInTheDocument()
  })

  it('summarizes suspended/silenced counts among actioned preview entries', () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({
      lastResult: result({
        preview: [
          entry({ account_id: 'a1', predicted_action: 'suspended' }),
          entry({ account_id: 'a2', predicted_action: 'silenced' }),
          entry({ account_id: 'a3', predicted_action: 'silenced' }),
        ],
      }),
    })
    expect(screen.getByText(/1 would be suspended, 0 would be frozen, 2 would be silenced\/limited/)).toBeInTheDocument()
  })

  it('counts frozen accounts in the summary, so the breakdown adds up', () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({
      lastResult: result({
        preview: [
          entry({ account_id: 'a1', predicted_action: 'frozen' }),
          entry({ account_id: 'a2', predicted_action: 'frozen' }),
          entry({ account_id: 'a3', predicted_action: 'silenced' }),
        ],
      }),
    })
    expect(screen.getByText(/0 would be suspended, 2 would be frozen, 1 would be silenced\/limited/)).toBeInTheDocument()
  })
})

describe('ScanResultPanel — errors and warnings', () => {
  it('shows an IPQS error banner', () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({ lastResult: result({ ipqs_error: 'rate limited' }) })
    expect(screen.getByText('rate limited')).toBeInTheDocument()
  })

  it('groups repeated service errors with a count', () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({ lastResult: result({ service_errors: ['DNS lookup failed spam.example', 'DNS lookup failed spam.example'] }) })
    expect(screen.getByText(/×2/)).toBeInTheDocument()
  })

  it('shows warnings', () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({ lastResult: result({ warnings: ['Some accounts were skipped'] }) })
    expect(screen.getByText('Some accounts were skipped')).toBeInTheDocument()
  })
})

describe('ScanResultPanel — preview list', () => {
  it('shows "No eligible accounts found" when preview is empty', () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({ lastResult: result({ preview: [] }) })
    expect(screen.getByText('No eligible accounts found.')).toBeInTheDocument()
  })

  it('renders an entry row with score, username, email, and badges', () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel()
    expect(screen.getByText('75')).toBeInTheDocument()
    expect(screen.getByText('suspicious1@example.com')).toBeInTheDocument()
    expect(screen.getByText('Would Silence/Limit')).toBeInTheDocument()
  })

  it('blurs the email in demo mode', () => {
    localStorage.setItem('demoMode', '1')
    vi.stubGlobal('fetch', vi.fn())
    renderPanel()
    expect(screen.getByText('suspicious1@example.com')).toHaveClass('blur-sm')
  })

  it('links to the account on the instance admin UI', () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({ instanceUrl: 'https://mastodon.example' })
    const link = screen.getByRole('link')
    expect(link).toHaveAttribute('href', 'https://mastodon.example/admin/accounts/a1')
  })

  it('expands a row to show reasons and dismisses back on second click', async () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel()
    expect(screen.queryByText('disposable email domain')).not.toBeInTheDocument()

    await userEvent.click(screen.getByText('75'))
    expect(screen.getByText('disposable email domain')).toBeInTheDocument()
    expect(screen.getByText('no avatar set')).toBeInTheDocument()

    await userEvent.click(screen.getByText('75'))
    expect(screen.queryByText('disposable email domain')).not.toBeInTheDocument()
  })

  it('shows an IP reputation card when the entry has vendor data, and hides it otherwise', async () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({
      lastResult: result({
        preview: [entry({
          ip_reputation: {
            vendor: 'ipqs', fraud_score: 82, proxy: true, vpn: false, tor: false,
            bot_status: true, recent_abuse: false, country_code: 'US', isp: 'Example ISP', domain: null,
          },
        })],
      }),
    })
    await userEvent.click(screen.getByText('75'))
    expect(screen.getByText('IPQualityScore IP reputation')).toBeInTheDocument()
    expect(screen.queryByText(/IPQualityScore email reputation/)).not.toBeInTheDocument()
  })

  it('shows "Action Taken" instead of Take Action for a completed (non-dry) run', async () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({ lastResult: result({ dry_run: false }) })
    await userEvent.click(screen.getByText('75'))
    expect(screen.getByText('Action Taken')).toBeInTheDocument()
    expect(screen.queryByText('Take Action')).not.toBeInTheDocument()
  })

  it('shows an "unavailable" message when account status is unknown for a dry run', async () => {
    vi.stubGlobal('fetch', vi.fn())
    renderPanel({ lastResult: result({ preview: [entry({ account_status: null })] }) })
    await userEvent.click(screen.getByText('75'))
    expect(screen.getByText('Account status unknown — actions unavailable.')).toBeInTheDocument()
  })
})

describe('ScanResultPanel — take action', () => {
  it('performs a manual suspend after confirmation and reports it via onActionTaken', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)
    const onActionTaken = vi.fn()
    renderPanel({ onActionTaken })
    await userEvent.click(screen.getByText('75'))

    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.click(screen.getByRole('button', { name: 'Suspend account' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/admin/accounts/a1/action')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({
        type: 'suspend', username: 'suspicious1', send_email_notification: true, scores_ref: 'run-1',
      })
    })
    expect(onActionTaken).toHaveBeenCalledWith('a1')
  })

  it('does not call the action API when the modal is cancelled', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)
    renderPanel()
    await userEvent.click(screen.getByText('75'))
    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/admin/accounts/a1/action')).toBe(false)
  })

  it('updates the Current Status badge after silencing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({})))
    renderPanel()
    await userEvent.click(screen.getByText('75'))
    await userEvent.click(screen.getByRole('button', { name: 'Silence' }))
    await userEvent.click(screen.getByRole('button', { name: 'Limit account' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unsilence' })).toBeInTheDocument())
  })

  it('shows Approve/Reject for an unapproved account, and rejecting removes the row', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)
    const onAccountRejected = vi.fn()
    renderPanel({
      lastResult: result({ preview: [entry({ account_status: { suspended: false, silenced: false, disabled: false, approved: false, confirmed: false } })] }),
      onAccountRejected,
    })
    await userEvent.click(screen.getByText('75'))

    await userEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await userEvent.click(screen.getByRole('button', { name: 'Reject signup' }))
    await waitFor(() => expect(onAccountRejected).toHaveBeenCalledWith('a1'))
    expect(screen.getByText('No eligible accounts found.')).toBeInTheDocument()
  })

  it.each([
    ['Approve', null, '/api/admin/accounts/a1/approve'],
    ['Reject', 'Reject signup', '/api/admin/accounts/a1/reject'],
  ] as const)('sends %s with the dry run it was taken from, so its reasons are logged', async (button, confirm, url) => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)
    renderPanel({
      lastResult: result({ preview: [entry({ account_status: { suspended: false, silenced: false, disabled: false, approved: false, confirmed: false } })] }),
    })
    await userEvent.click(screen.getByText('75'))

    await userEvent.click(screen.getByRole('button', { name: button }))
    if (confirm) await userEvent.click(screen.getByRole('button', { name: confirm }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => u === url)
      expect(JSON.parse((call![1] as RequestInit).body as string)).toMatchObject({ scores_ref: 'run-1' })
    })
  })

  it('keeps the modal open with the error and the warning text when the action fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: 'boom' }, false)))
    renderPanel()
    await userEvent.click(screen.getByText('75'))
    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await userEvent.type(screen.getByRole('textbox', { name: /Custom warning/ }), 'Long warning')
    await userEvent.click(screen.getByRole('button', { name: 'Suspend account' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('boom'))
    expect(screen.getByRole('textbox', { name: /Custom warning/ })).toHaveValue('Long warning')
  })
})

