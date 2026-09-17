// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
// Unit-testing the core implementation specifically — intentionally bypasses
// the saas_else_core alias used by app code (which would pull in the SaaS override).
// eslint-disable-next-line seam/use-alias-for-overridden
import SettingsTab from './SettingsTab.tsx'
import type { AuthStatus } from '../auth-types.ts'

// WebhookSection fetches /api/webhook/status and /api/webhook/deliveries on
// mount; stub both out so these tests don't make a real network call.
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
    ok: true,
    json: async () => url === '/api/webhook/deliveries'
      ? { deliveries: [] }
      : { webhook_active: false, webhook_url: null, webhook_base_url_configured: false },
  })))
})
afterEach(() => vi.unstubAllGlobals())

function auth(overrides: Partial<AuthStatus> = {}): AuthStatus {
  return { authenticated: true, scope: 'read', ...overrides }
}

describe('SettingsTab', () => {
  it('renders the permissions and privacy sections', () => {
    render(<SettingsTab auth={auth()} onLogout={vi.fn()} onRefresh={vi.fn()} />)
    expect(screen.getByText('Settings')).toBeInTheDocument()
    expect(screen.getByText('Mastodon permissions')).toBeInTheDocument()
    expect(screen.getByText('Privacy')).toBeInTheDocument()
  })

  it('shows read-only access when the scope has no write grant', () => {
    render(<SettingsTab auth={auth({ scope: 'read' })} onLogout={vi.fn()} onRefresh={vi.fn()} />)
    expect(screen.getByText('Read-only')).toBeInTheDocument()
  })

  it('shows read + write access when the scope includes a write grant', () => {
    render(<SettingsTab auth={auth({ scope: 'read write' })} onLogout={vi.fn()} onRefresh={vi.fn()} />)
    expect(screen.getByText('Read + write')).toBeInTheDocument()
  })

  it('groups Mastodon permissions and the webhook section under the connected instance\'s host label', () => {
    render(<SettingsTab auth={auth({ instance_url: 'https://mastodon.example.com' })} onLogout={vi.fn()} onRefresh={vi.fn()} />)
    expect(screen.getByText('mastodon.example.com')).toBeInTheDocument()
    expect(screen.getByText('Mastodon permissions')).toBeInTheDocument()
    expect(screen.getByText('Webhook (account.created)')).toBeInTheDocument()
  })

  it('does not show an instance host label when there is no connected instance', () => {
    render(<SettingsTab auth={auth({ instance_url: undefined })} onLogout={vi.fn()} onRefresh={vi.fn()} />)
    expect(screen.queryByText('mastodon.example.com')).not.toBeInTheDocument()
    expect(screen.getByText('Mastodon permissions')).toBeInTheDocument()
  })
})
