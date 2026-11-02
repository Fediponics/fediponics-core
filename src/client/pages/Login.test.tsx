// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
// Unit-testing the core implementation specifically — intentionally bypasses
// the saas_else_core alias used by app code (which would pull in the SaaS override).
// eslint-disable-next-line seam/use-alias-for-overridden
import Login from './Login.tsx'

const startOauth = vi.fn()
vi.mock('../lib/startOauth.ts', () => ({ startOauth: (...args: unknown[]) => startOauth(...args) }))
vi.mock('saas_else_core/components/FediponicsWordmark', () => ({ default: () => null }))

function stubSignupMode(body: { mode: string; instance_domain?: string | null }) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })))
}

describe('core Login (single-instance)', () => {
  beforeEach(() => { startOauth.mockReset() })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it('pins sign-in to the configured instance and starts OAuth for it', async () => {
    stubSignupMode({ mode: 'open', instance_domain: 'locked.social' })
    startOauth.mockReturnValue(new Promise(() => {}))
    render(<Login onLogin={() => {}} />)

    expect(await screen.findByText('locked.social')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mastodon' }))

    expect(startOauth).toHaveBeenCalledWith('/auth/login', { instance: 'locked.social' })
    expect(await screen.findByRole('button', { name: 'Redirecting...' })).toBeDisabled()
  })

  it('shows the failure and lets the user try again', async () => {
    stubSignupMode({ mode: 'open', instance_domain: 'locked.social' })
    startOauth.mockResolvedValue('Could not reach your instance.')
    render(<Login onLogin={() => {}} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Mastodon' }))

    expect(await screen.findByText('Could not reach your instance.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in with Mastodon' })).toBeEnabled()
  })

  it('explains the missing setup and offers no sign-in when no instance is configured', async () => {
    stubSignupMode({ mode: 'open', instance_domain: null })
    render(<Login onLogin={() => {}} />)

    expect(await screen.findByText(/isn’t configured yet/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in with Mastodon' })).toBeDisabled()
  })

  it('says signups are closed, except on the forced sign-in page', async () => {
    stubSignupMode({ mode: 'closed', instance_domain: 'locked.social' })
    render(<Login onLogin={() => {}} />)
    expect(await screen.findByText(/New signups are currently closed/)).toBeInTheDocument()
    cleanup()

    render(<Login onLogin={() => {}} forceSignIn />)
    await screen.findByText('locked.social')
    expect(screen.queryByText(/New signups are currently closed/)).not.toBeInTheDocument()
  })

  it('shows the error the server sent the user back with', async () => {
    window.history.replaceState(null, '', '/signin?error=blocked')
    stubSignupMode({ mode: 'open', instance_domain: 'locked.social' })
    render(<Login onLogin={() => {}} />)
    expect(await screen.findByText(/blocked from accessing/i)).toBeInTheDocument()
  })

  it('still renders when the signup-mode check fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    render(<Login onLogin={() => {}} />)
    await waitFor(() => expect(screen.getByText(/isn’t configured yet/)).toBeInTheDocument())
  })
})
