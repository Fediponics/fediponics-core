// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ScannerKeySection, type ScannerKeyTokenInfo } from './ScannerKeySection.tsx'

function tokenInfo(overrides: Partial<ScannerKeyTokenInfo> = {}): ScannerKeyTokenInfo {
  return {
    current_token_id: '1',
    preferred_token_id: null,
    chosen_username: null,
    chosen_state: 'ok',
    username: 'alice',
    available: [
      { id: '1', username: 'alice', display_name: 'Alice Admin', created_at: 0, scope: 'admin:read admin:write' },
      { id: '2', username: 'readonly-bob', display_name: null, created_at: 0, scope: 'admin:read' },
    ],
    releases_on_switch: false,
    ...overrides,
  }
}

function renderSection(overrides: Partial<{
  tokenInfo: ScannerKeyTokenInfo
  tokenSaving: boolean
  onSetPreferred: (id: string | null) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  ephemeralTokenMode: boolean
}> = {}) {
  const props = {
    tokenInfo: tokenInfo(),
    tokenSaving: false,
    onSetPreferred: vi.fn(),
    open: false,
    onOpenChange: vi.fn(),
    ephemeralTokenMode: false,
    ...overrides,
  }
  const utils = render(<ScannerKeySection {...props} />)
  return { ...utils, ...props }
}

describe('ScannerKeySection — closed', () => {
  it('shows the current username', () => {
    renderSection()
    expect(screen.getByText('@alice')).toBeInTheDocument()
  })

  it('says when no account is chosen', () => {
    renderSection({ tokenInfo: tokenInfo({ current_token_id: null, chosen_state: 'none', username: null }) })
    expect(screen.getByText('none chosen')).toBeInTheDocument()
  })

  it('names the chosen account while it is signed out', () => {
    renderSection({ tokenInfo: tokenInfo({ current_token_id: null, preferred_token_id: '3', chosen_username: 'bot', chosen_state: 'signed_out', username: null }) })
    expect(screen.getByText('@bot · signed out')).toBeInTheDocument()
  })

  it("says when the chosen account's stored token can't be used, rather than signed out", () => {
    const unusable = tokenInfo({ current_token_id: null, preferred_token_id: '3', chosen_username: 'bot', chosen_state: 'unusable', username: null })
    const { unmount } = renderSection({ tokenInfo: unusable })
    expect(screen.getByText("@bot · token can't be used")).toBeInTheDocument()
    unmount()
    renderSection({ open: true, tokenInfo: unusable })
    expect(screen.getByRole('option', { name: "@bot (token can't be used)" })).toBeDisabled()
    expect(screen.getByTestId('paused-signed-out')).toHaveTextContent("@bot's stored token can't be used")
  })

  it('calls onOpenChange(true) when clicked', async () => {
    const { onOpenChange } = renderSection()
    await userEvent.click(screen.getByRole('button'))
    expect(onOpenChange).toHaveBeenCalledWith(true)
  })
})

describe('ScannerKeySection — open', () => {
  it('shows a select populated with the available tokens', () => {
    renderSection({ open: true })
    expect(screen.getByText('@alice (Alice Admin)')).toBeInTheDocument()
    expect(screen.getByText('@readonly-bob (read-only)')).toBeInTheDocument()
  })

  it('disables the read-only option', () => {
    renderSection({ open: true })
    expect(screen.getByRole('option', { name: '@readonly-bob (read-only)' })).toBeDisabled()
    expect(screen.getByRole('option', { name: '@alice (Alice Admin)' })).not.toBeDisabled()
  })

  it('shows "No tokens available." instead of the select when available is empty', () => {
    renderSection({ open: true, tokenInfo: tokenInfo({ available: [] }) })
    expect(screen.getByText('No tokens available.')).toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('calls onSetPreferred with the id and closes on selecting a write-capable token', async () => {
    const { onSetPreferred, onOpenChange } = renderSection({ open: true })
    await userEvent.selectOptions(screen.getByRole('combobox'), '1')
    expect(onSetPreferred).toHaveBeenCalledWith('1')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('cannot select a read-only token (the option is disabled)', async () => {
    const { onSetPreferred } = renderSection({ open: true })
    await userEvent.selectOptions(screen.getByRole('combobox'), '2').catch(() => {})
    expect(onSetPreferred).not.toHaveBeenCalled()
  })

  it('calls onSetPreferred(null) when "None" is selected', async () => {
    const { onSetPreferred } = renderSection({ open: true, tokenInfo: tokenInfo({ preferred_token_id: '2' }) })
    await userEvent.selectOptions(screen.getByRole('combobox'), '')
    expect(onSetPreferred).toHaveBeenCalledWith(null)
  })

  it('disables the select while tokenSaving is true', () => {
    renderSection({ open: true, tokenSaving: true })
    expect(screen.getByRole('combobox')).toBeDisabled()
  })

  it('calls onOpenChange(false) when the close button is clicked', async () => {
    const { onOpenChange } = renderSection({ open: true })
    await userEvent.click(screen.getByTitle('Close'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('shows the ephemeral-mode explanation when ephemeralTokenMode is true', () => {
    renderSection({ open: true, ephemeralTokenMode: true })
    expect(screen.getByText(/only runs manual scans you trigger from this dashboard/)).toBeInTheDocument()
  })

  it('shows the rate-limit budget explanation when ephemeralTokenMode is false', () => {
    renderSection({ open: true, ephemeralTokenMode: false })
    expect(screen.getByText(/shares the Mastodon API rate limit/)).toBeInTheDocument()
  })

  it('warns when switching away would sign the current account out', () => {
    renderSection({ open: true, tokenInfo: tokenInfo({ releases_on_switch: true }) })
    expect(screen.getByTestId('releases-on-switch')).toHaveTextContent('Switching away signs @alice out')
  })

  it('keeps a signed-out choice selected and says it is paused until they sign in', async () => {
    const { onSetPreferred } = renderSection({
      open: true, tokenInfo: tokenInfo({ current_token_id: null, preferred_token_id: '3', chosen_username: 'bot', chosen_state: 'signed_out', username: null }),
    })
    expect(screen.getByRole('option', { name: '@bot (signed out)' })).toBeDisabled()
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('signed-out')
    expect(screen.getByTestId('paused-signed-out')).toHaveTextContent("@bot is signed out, so this can't run until they sign in")
    await userEvent.selectOptions(screen.getByRole('combobox'), '1')
    expect(onSetPreferred).toHaveBeenCalledWith('1')
  })

  it('has no switch warning when the current account would be kept', () => {
    renderSection({ open: true })
    expect(screen.queryByTestId('releases-on-switch')).not.toBeInTheDocument()
  })

  it('always shows the read-only tokens warning', () => {
    renderSection({ open: true })
    expect(screen.getByText(/Read-only tokens can't take auto-actions/)).toBeInTheDocument()
  })
})
