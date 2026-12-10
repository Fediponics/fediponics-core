// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
// Unit-testing the core implementation specifically — intentionally bypasses
// the saas_else_core alias used by app code (which would pull in the SaaS override).
// eslint-disable-next-line seam/use-alias-for-overridden
import SettingsTab from './SettingsTab.tsx'
// eslint-disable-next-line seam/use-alias-for-overridden
import AccountTab from './AccountTab.tsx'
import type { AuthStatus } from '../auth-types.ts'

// WebhookSection and SignedInDevices fetch on mount; stub them out.
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
    ok: true,
    json: async () => url === '/api/webhook/deliveries'
      ? { deliveries: [] }
      : url === '/auth/browsers'
        ? { browsers: [] }
        : { webhook_active: false, webhook_url: null, webhook_base_url_configured: false },
  })))
})
afterEach(() => vi.unstubAllGlobals())

function auth(overrides: Partial<AuthStatus> = {}): AuthStatus {
  return { authenticated: true, scope: 'read', ...overrides }
}

describe('SettingsTab (the instance)', () => {
  it('shows the webhook and your access to the instance, not personal settings', () => {
    render(<SettingsTab auth={auth()} onLogout={vi.fn()} onRefresh={vi.fn()} />)
    expect(screen.getByText('Settings')).toBeInTheDocument()
    expect(screen.getByText('Webhook (account.created)')).toBeInTheDocument()
    expect(screen.getByText('Your access')).toBeInTheDocument()
    expect(screen.getByText('Mastodon permissions')).toBeInTheDocument()
    expect(screen.queryByText('Privacy')).not.toBeInTheDocument()
  })

  it('shows read-only access when the scope has no write grant', () => {
    render(<SettingsTab auth={auth({ scope: 'read' })} onLogout={vi.fn()} onRefresh={vi.fn()} />)
    expect(screen.getByText('Read-only')).toBeInTheDocument()
  })

  it('shows read + write access when the scope includes a write grant', () => {
    render(<SettingsTab auth={auth({ scope: 'read write' })} onLogout={vi.fn()} onRefresh={vi.fn()} />)
    expect(screen.getByText('Read + write')).toBeInTheDocument()
  })
})

describe('AccountTab', () => {
  it('shows where you are signed in and privacy, not instance settings', async () => {
    render(<AccountTab auth={auth()} onLogout={vi.fn()} onRefresh={vi.fn()} />)
    expect(screen.getByText('Account')).toBeInTheDocument()
    expect(await screen.findByText("Where you're signed in")).toBeInTheDocument()
    expect(screen.getByText('Privacy')).toBeInTheDocument()
    expect(screen.queryByText('Mastodon permissions')).not.toBeInTheDocument()
  })
})
