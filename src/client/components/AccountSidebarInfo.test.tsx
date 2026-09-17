// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
// Unit-testing the core implementation specifically — intentionally bypasses
// the saas_else_core alias used by app code (which would pull in the SaaS override).
// eslint-disable-next-line seam/use-alias-for-overridden
import AccountSidebarInfo from './AccountSidebarInfo.tsx'
import type { AuthStatus } from '../auth-types.ts'

function auth(overrides: Partial<AuthStatus> = {}): AuthStatus {
  return { authenticated: true, ...overrides }
}

describe('AccountSidebarInfo', () => {
  it('shows the instance hostname (without protocol/path)', () => {
    render(<AccountSidebarInfo auth={auth({ instance_url: 'https://mastodon.example.com/' })} onSelectTab={vi.fn()} />)
    expect(screen.getByText('mastodon.example.com')).toBeInTheDocument()
  })

  it('shows the @username when present', () => {
    render(<AccountSidebarInfo auth={auth({ instance_url: 'https://test.social', username: 'alice' })} onSelectTab={vi.fn()} />)
    expect(screen.getByText('@alice')).toBeInTheDocument()
  })

  it('omits the username line when username is absent', () => {
    render(<AccountSidebarInfo auth={auth({ instance_url: 'https://test.social' })} onSelectTab={vi.fn()} />)
    expect(screen.queryByText(/^@/)).not.toBeInTheDocument()
  })

  it('renders without an instance color ring when instance_url is absent', () => {
    const { container } = render(<AccountSidebarInfo auth={auth()} onSelectTab={vi.fn()} />)
    expect((container.firstChild as HTMLElement).style.boxShadow).toBe('')
  })
})
