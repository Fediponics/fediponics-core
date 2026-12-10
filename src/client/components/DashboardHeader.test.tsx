// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import DashboardHeader from './DashboardHeader.tsx'

describe('DashboardHeader', () => {
  it('shows the nav-toggle button when isCurrentAuthedHost is true', () => {
    render(
      <DashboardHeader
        onNavigateHome={vi.fn()} onLogout={vi.fn()} isCurrentAuthedHost onToggleNav={vi.fn()}
        ephemeralTokenMode={false} tokenWillBeDeletedOnLogout={false}
      />,
    )
    expect(screen.getAllByRole('button')).toHaveLength(3)
  })

  it('hides the nav-toggle button when isCurrentAuthedHost is false', () => {
    render(
      <DashboardHeader
        onNavigateHome={vi.fn()} onLogout={vi.fn()} isCurrentAuthedHost={false} onToggleNav={vi.fn()}
        ephemeralTokenMode={false} tokenWillBeDeletedOnLogout={false}
      />,
    )
    expect(screen.getAllByRole('button')).toHaveLength(2)
  })

  it('calls onToggleNav when the nav-toggle button is clicked', async () => {
    const onToggleNav = vi.fn()
    render(
      <DashboardHeader
        onNavigateHome={vi.fn()} onLogout={vi.fn()} isCurrentAuthedHost onToggleNav={onToggleNav}
        ephemeralTokenMode={false} tokenWillBeDeletedOnLogout={false}
      />,
    )
    await userEvent.click(screen.getAllByRole('button')[0])
    expect(onToggleNav).toHaveBeenCalledOnce()
  })

  it('calls onNavigateHome when the logo/title button is clicked', async () => {
    const onNavigateHome = vi.fn()
    render(
      <DashboardHeader
        onNavigateHome={onNavigateHome} onLogout={vi.fn()} isCurrentAuthedHost={false} onToggleNav={vi.fn()}
        ephemeralTokenMode={false} tokenWillBeDeletedOnLogout={false}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: /Fediponics/ }))
    expect(onNavigateHome).toHaveBeenCalledOnce()
  })

  it('calls onLogout when Sign out is clicked', async () => {
    const onLogout = vi.fn()
    render(
      <DashboardHeader
        onNavigateHome={vi.fn()} onLogout={onLogout} isCurrentAuthedHost={false} onToggleNav={vi.fn()}
        ephemeralTokenMode={false} tokenWillBeDeletedOnLogout={false}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(onLogout).toHaveBeenCalledOnce()
  })

  it('shows a gray button and a "kept" tooltip when the token is in use (Store mode, not deleted on logout)', () => {
    render(
      <DashboardHeader
        onNavigateHome={vi.fn()} onLogout={vi.fn()} isCurrentAuthedHost={false} onToggleNav={vi.fn()}
        ephemeralTokenMode={false} tokenWillBeDeletedOnLogout={false}
      />,
    )
    const button = screen.getByRole('button', { name: 'Sign out' })
    expect(button.className).not.toContain('bg-orange-500')
    expect(screen.getByText(/Bot Scanner token storage.*keeps the stored Mastodon auth token.*pinned/)).toBeInTheDocument()
  })

  it('names the features keeping the token', () => {
    render(
      <DashboardHeader
        onNavigateHome={vi.fn()} onLogout={vi.fn()} isCurrentAuthedHost={false} onToggleNav={vi.fn()}
        ephemeralTokenMode={false} tokenWillBeDeletedOnLogout={false} tokenKeptFor={['Bot scanner', 'Timeline scan']}
      />,
    )
    expect(screen.getByText(/keeps the stored Mastodon auth token, because Bot scanner and Timeline scan use it\./)).toBeInTheDocument()
  })

  it('shows an orange button and an "unused token" tooltip when in Store mode but nothing relies on the token', () => {
    render(
      <DashboardHeader
        onNavigateHome={vi.fn()} onLogout={vi.fn()} isCurrentAuthedHost={false} onToggleNav={vi.fn()}
        ephemeralTokenMode={false} tokenWillBeDeletedOnLogout
      />,
    )
    const button = screen.getByRole('button', { name: 'Sign out' })
    expect(button.className).toContain('bg-orange-500')
    expect(screen.getByText(/Bot Scanner token storage.*nothing is currently using this token/)).toBeInTheDocument()
  })

  it('shows an orange button and an ephemeral-mode tooltip when ephemeralTokenMode is true', () => {
    render(
      <DashboardHeader
        onNavigateHome={vi.fn()} onLogout={vi.fn()} isCurrentAuthedHost={false} onToggleNav={vi.fn()}
        ephemeralTokenMode tokenWillBeDeletedOnLogout
      />,
    )
    const button = screen.getByRole('button', { name: 'Sign out' })
    expect(button.className).toContain('bg-orange-500')
    expect(screen.getByText(/Bot Scanner token storage.*Ephemeral.*deletes the stored Mastodon auth token/)).toBeInTheDocument()
  })
})
