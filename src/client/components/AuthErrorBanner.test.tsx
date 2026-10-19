// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AuthErrorBanner from './AuthErrorBanner.tsx'

afterEach(() => { window.history.replaceState(null, '', '/') })

describe('AuthErrorBanner', () => {
  it('shows ?auth_error= and strips it from the URL, keeping the rest', () => {
    window.history.replaceState(null, '', '/a.social/bot_scanner?tab=x&auth_error=oauth_cancelled#top')
    render(<AuthErrorBanner />)
    expect(screen.getByRole('alert')).toHaveTextContent('cancelled on Mastodon')
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/a.social/bot_scanner?tab=x#top')
  })

  it('shows ?error= only on /signin', () => {
    window.history.replaceState(null, '', '/signin?error=elevation_account_mismatch')
    const { unmount } = render(<AuthErrorBanner />)
    expect(screen.getByRole('alert')).toHaveTextContent('different Mastodon account')
    unmount()

    window.history.replaceState(null, '', '/settings?error=elevation_account_mismatch')
    render(<AuthErrorBanner />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('ignores unknown codes and can be dismissed', async () => {
    window.history.replaceState(null, '', '/?auth_error=<script>')
    const { unmount } = render(<AuthErrorBanner />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    unmount()

    window.history.replaceState(null, '', '/?auth_error=oauth_failed')
    render(<AuthErrorBanner />)
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
