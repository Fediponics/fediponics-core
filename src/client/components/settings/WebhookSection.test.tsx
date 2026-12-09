// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import WebhookSection from './WebhookSection.tsx'
import type { WebhookDelivery, WebhookInfo } from '../scanner/types.ts'

afterEach(() => vi.unstubAllGlobals())

// Routes by URL so /api/webhook/status and /api/webhook/deliveries (both
// fetched by every fetchInfo() call) get their own response shape, however
// many times each is called.
function mockWebhookFetch(info: WebhookInfo | null, deliveries: WebhookDelivery[] = []) {
  const fn = vi.fn((url: string) => {
    if (url === '/api/webhook/deliveries') {
      return Promise.resolve({ ok: true, json: async () => ({ deliveries }) })
    }
    return Promise.resolve({ ok: info !== null, json: async () => info })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('WebhookSection — not configured', () => {
  it('shows the APP_URL hint when there is no webhook URL yet', async () => {
    mockWebhookFetch({ webhook_active: false, webhook_url: null, webhook_base_url_configured: false })
    render(<WebhookSection />)
    expect(await screen.findByText(/APP_URL=https:\/\/your-server\.example\.com/)).toBeInTheDocument()
    expect(screen.getByText('Not configured')).toBeInTheDocument()
  })
})

describe('WebhookSection — plan gating', () => {
  it('shows a locked note (naming no specific tier) when webhook scanning is not on the current plan', async () => {
    mockWebhookFetch({ webhook_active: false, webhook_url: null, webhook_base_url_configured: false })
    render(<WebhookSection webhookScanningEnabled={false} />)
    expect(await screen.findByText(/can't trigger the Bot Scanner/)).toBeInTheDocument()
    expect(screen.queryByText(/Standard|Premium/)).not.toBeInTheDocument()
  })

  it('hides the locked note when webhook scanning is on the current plan', async () => {
    mockWebhookFetch({ webhook_active: false, webhook_url: null, webhook_base_url_configured: false })
    render(<WebhookSection webhookScanningEnabled={true} />)
    await screen.findByText('Not configured')
    expect(screen.queryByText(/can't trigger the Bot Scanner/)).not.toBeInTheDocument()
  })
})

describe('WebhookSection — configured but inactive', () => {
  const webhookInfo: WebhookInfo = {
    webhook_active: false,
    webhook_url: 'https://app.example.com/webhooks/abc',
    webhook_base_url_configured: true,
  }

  it('shows the webhook URL and secret input', async () => {
    mockWebhookFetch(webhookInfo)
    render(<WebhookSection />)
    expect(await screen.findByText(webhookInfo.webhook_url!)).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Paste secret here…')).toBeInTheDocument()
  })

  it('copies the webhook URL when Copy is clicked', async () => {
    mockWebhookFetch(webhookInfo)
    const writeText = vi.fn().mockResolvedValue(undefined)
    render(<WebhookSection />)
    await screen.findByText(webhookInfo.webhook_url!)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith(webhookInfo.webhook_url)
  })

  it('disables "Save secret" when the input is empty', async () => {
    mockWebhookFetch(webhookInfo)
    render(<WebhookSection />)
    expect(await screen.findByRole('button', { name: 'Save secret' })).toBeDisabled()
  })

  // Regression: a secret can be rejected (recorded as a delivery) before it's
  // ever saved here, e.g. the admin pasted the URL into Mastodon first. That
  // failure must be visible during setup, not just once webhook_active flips.
  it('shows the deliveries panel during setup, before the secret is saved', async () => {
    mockWebhookFetch(webhookInfo, [
      { id: 1, received_at: Math.floor(Date.now() / 1000), event: null, username: null, signature_present: false, signature_valid: false, outcome: 'missing_signature', via_legacy_id: false },
    ])
    render(<WebhookSection />)
    expect(await screen.findByText('Rejected: no signature sent')).toBeInTheDocument()
  })

  it('enables "Save secret" once a secret is entered, and posts it on click', async () => {
    const fetchMock = mockWebhookFetch(webhookInfo)
    render(<WebhookSection />)
    await screen.findByPlaceholderText('Paste secret here…')

    await userEvent.type(screen.getByPlaceholderText('Paste secret here…'), 'shh')
    const button = screen.getByRole('button', { name: 'Save secret' })
    expect(button).not.toBeDisabled()
    await userEvent.click(button)

    expect(fetchMock).toHaveBeenCalledWith('/api/webhook/secret', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ secret: 'shh' }),
    }))
  })
})

describe('WebhookSection — active', () => {
  const webhookInfo: WebhookInfo = {
    webhook_active: true,
    webhook_url: 'https://app.example.com/webhooks/abc',
    webhook_base_url_configured: true,
  }

  it('hides the setup instructions once active', async () => {
    mockWebhookFetch(webhookInfo)
    render(<WebhookSection />)
    await screen.findByText('Connected')
    expect(screen.queryByPlaceholderText('Paste secret here…')).not.toBeInTheDocument()
  })

  // Regression: webhook_active and webhook_url are independent — a secret can
  // be saved (and deliveries can exist) even when APP_URL isn't configured, so
  // the deliveries panel must not be nested under a webhook_url check.
  it('still shows the deliveries panel when active but webhook_url is null (APP_URL unset)', async () => {
    mockWebhookFetch({ webhook_active: true, webhook_url: null, webhook_base_url_configured: false }, [
      { id: 1, received_at: Math.floor(Date.now() / 1000), event: 'account.created', username: 'newbie', signature_present: true, signature_valid: true, outcome: 'processed', via_legacy_id: false },
    ])
    render(<WebhookSection />)
    await screen.findByText('Connected')
    expect(screen.getByRole('button', { name: 'Disable webhook' })).toBeInTheDocument()
    expect(screen.getByText('Received')).toBeInTheDocument()
    expect(screen.queryByText(/APP_URL=https:\/\/your-server\.example\.com/)).not.toBeInTheDocument()
  })

  it('calls the disable endpoint when "Disable webhook" is clicked', async () => {
    const fetchMock = mockWebhookFetch(webhookInfo)
    render(<WebhookSection />)
    await screen.findByRole('button', { name: 'Disable webhook' })

    await userEvent.click(screen.getByRole('button', { name: 'Disable webhook' }))

    expect(fetchMock).toHaveBeenCalledWith('/api/webhook/disable', expect.objectContaining({ method: 'POST' }))
  })

  it('shows a hint when no deliveries have been recorded yet', async () => {
    mockWebhookFetch(webhookInfo, [])
    render(<WebhookSection />)
    expect(await screen.findByText(/No webhook deliveries recorded yet/)).toBeInTheDocument()
  })

  it('lists recent deliveries with their outcome', async () => {
    mockWebhookFetch(webhookInfo, [
      { id: 2, received_at: Math.floor(Date.now() / 1000), event: null, username: null, signature_present: true, signature_valid: false, outcome: 'bad_signature', via_legacy_id: false },
      { id: 1, received_at: Math.floor(Date.now() / 1000) - 60, event: 'account.created', username: 'newbie', signature_present: true, signature_valid: true, outcome: 'processed', via_legacy_id: false },
    ])
    render(<WebhookSection />)
    expect(await screen.findByText('Rejected: signature mismatch')).toBeInTheDocument()
    expect(screen.getByText('Received')).toBeInTheDocument()
    expect(screen.getByText('@newbie')).toBeInTheDocument()
    expect(screen.queryByText(/older webhook URL/)).not.toBeInTheDocument()
  })

  it('asks for the new URL when the latest delivery came in on the legacy numeric URL', async () => {
    mockWebhookFetch(webhookInfo, [
      { id: 1, received_at: Math.floor(Date.now() / 1000), event: 'account.created', username: 'newbie', signature_present: true, signature_valid: true, outcome: 'processed', via_legacy_id: true },
    ])
    render(<WebhookSection />)
    expect(await screen.findByText(/older webhook URL/)).toBeInTheDocument()
    expect(screen.getByText(webhookInfo.webhook_url!)).toBeInTheDocument()
  })

  it('keeps asking for the new URL when a newer rejected request came in on the new URL', async () => {
    mockWebhookFetch(webhookInfo, [
      { id: 2, received_at: Math.floor(Date.now() / 1000), event: null, username: null, signature_present: false, signature_valid: false, outcome: 'missing_signature', via_legacy_id: false },
      { id: 1, received_at: Math.floor(Date.now() / 1000) - 60, event: 'account.created', username: 'newbie', signature_present: true, signature_valid: true, outcome: 'processed', via_legacy_id: true },
    ])
    render(<WebhookSection />)
    expect(await screen.findByText(/older webhook URL/)).toBeInTheDocument()
  })
})
