// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import MastodonPermissions from './MastodonPermissions.tsx'

afterEach(() => vi.unstubAllGlobals())

function renderPermissions(scope: string, onLogout = vi.fn()) {
  const utils = render(<MastodonPermissions scope={scope} onLogout={onLogout} />)
  return { ...utils, onLogout }
}

describe('MastodonPermissions — read-only', () => {
  it('shows the read-only badge', () => {
    renderPermissions('read')
    expect(screen.getByText('Read-only')).toBeInTheDocument()
  })

  it('shows a "Grant write access" button', () => {
    renderPermissions('read')
    expect(screen.getByRole('button', { name: 'Grant write access' })).toBeInTheDocument()
  })

  it('redirects to elevation when clicked', async () => {
    const location = { href: '' }
    vi.stubGlobal('location', location)
    renderPermissions('read')
    await userEvent.click(screen.getByRole('button', { name: 'Grant write access' }))
    expect(location.href).toContain('/auth/elevate')
  })
})

describe('MastodonPermissions — read+write', () => {
  it('shows the read+write badge', () => {
    renderPermissions('read write')
    expect(screen.getByText('Read + write')).toBeInTheDocument()
  })

  it('shows a "Switch to read-only" button', () => {
    renderPermissions('read write')
    expect(screen.getByRole('button', { name: 'Switch to read-only' })).toBeInTheDocument()
  })

  it('does nothing when the confirm dialog is declined', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(false))
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { onLogout } = renderPermissions('read write')
    await userEvent.click(screen.getByRole('button', { name: 'Switch to read-only' }))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(onLogout).not.toHaveBeenCalled()
  })

  it('downgrades and logs out when confirmed and revoke succeeds', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ revoked: true }),
    }))
    vi.stubGlobal('alert', vi.fn())
    const { onLogout } = renderPermissions('read write')
    await userEvent.click(screen.getByRole('button', { name: 'Switch to read-only' }))
    expect(onLogout).toHaveBeenCalled()
    expect(window.alert).not.toHaveBeenCalled()
  })

  it('warns before logging out when the instance-side revoke fails', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ revoked: false }),
    }))
    const alertMock = vi.fn()
    vi.stubGlobal('alert', alertMock)
    const { onLogout } = renderPermissions('read write')
    await userEvent.click(screen.getByRole('button', { name: 'Switch to read-only' }))
    expect(alertMock).toHaveBeenCalled()
    expect(onLogout).toHaveBeenCalled()
  })

  it('does not log out when the downgrade request fails', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
    const { onLogout } = renderPermissions('read write')
    await userEvent.click(screen.getByRole('button', { name: 'Switch to read-only' }))
    expect(onLogout).not.toHaveBeenCalled()
  })
})
