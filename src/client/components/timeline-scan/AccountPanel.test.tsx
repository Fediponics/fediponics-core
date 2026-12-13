// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AccountPanel, { signOutFate, type Account } from './AccountPanel.tsx'

function account(overrides: Partial<Account> = {}): Account {
  return {
    token_id: 't1', username: 'alice', chosen_state: 'ok', can_report: true, signed_in: true, is_you: true,
    all_tokens_ephemeral: false, also_kept_by: [],
    available: [
      { id: 't1', username: 'alice', display_name: null, created_at: 1, can_report: true, is_you: true },
      { id: 't2', username: 'bob', display_name: 'Bob', created_at: 2, can_report: false, is_you: false },
    ],
    ...overrides,
  }
}

describe('signOutFate', () => {
  it('says the token is kept with stored tokens, and who else uses it', () => {
    expect(signOutFate(account())).toMatch(/^Kept when @alice signs out/)
    expect(signOutFate(account({ also_kept_by: ['Bot scanner'] }))).toMatch(/Bot scanner also uses it\.$/)
  })

  it("says the instance's Ephemeral mode deletes it at sign-out", () => {
    expect(signOutFate(account({ all_tokens_ephemeral: true }))).toMatch(/^Deleted when @alice signs out: this instance's token storage is Ephemeral/)
  })

  it('says a signed-out chosen account resumes at their next sign-in, in either mode', () => {
    const gone = account({ token_id: null, username: 'alice', chosen_state: 'signed_out' })
    expect(signOutFate(gone)).toMatch(/resumes when they sign in to Fediponics again/)
    expect(signOutFate({ ...gone, all_tokens_ephemeral: true })).toMatch(/resumes when they sign in to Fediponics again/)
    expect(signOutFate(account({ token_id: null, username: null, chosen_state: 'none' }))).toMatch(/^No token is stored/)
  })

  it("says when the chosen account's stored token can't be used, rather than signed out", () => {
    expect(signOutFate(account({ token_id: null, chosen_state: 'unusable' }))).toMatch(/^@alice's stored token can't be used/)
  })
})

describe('AccountPanel', () => {
  const panel = (a: Account, handlers: { onChoose?: () => void } = {}) => render(
    <MemoryRouter><AccountPanel account={a} busy={false} onChoose={handlers.onChoose ?? vi.fn()} /></MemoryRouter>,
  )

  it('collapses to the account and its token\'s sign-out fate when nothing needs attention', () => {
    panel(account())
    expect(screen.queryByLabelText('Runs as')).toBeNull()
    expect(screen.getByText('token kept at sign-out')).toHaveAttribute('title', expect.stringMatching(/^Kept when @alice signs out/))
    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    expect(screen.getByLabelText('Runs as')).toBeInTheDocument()
  })

  it('keeps a signed-out choice selected, and can forget it', () => {
    const onChoose = vi.fn()
    panel(account({ token_id: null, username: 'alice', chosen_state: 'signed_out', signed_in: false }), { onChoose })
    expect(screen.getByRole('option', { name: '@alice (signed out)' })).toBeDisabled()
    expect((screen.getByLabelText('Runs as') as HTMLSelectElement).value).toBe('signed-out')
    fireEvent.change(screen.getByLabelText('Runs as'), { target: { value: '' } })
    expect(onChoose).toHaveBeenCalledWith(null)
  })

  it('stays open while no account is chosen', () => {
    panel(account({ token_id: null, username: null, chosen_state: 'none' }))
    expect(screen.getByLabelText('Runs as')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Hide' })).toBeNull()
  })

  it('warns that switching away signs the account out only when nobody else keeps it', () => {
    const { unmount } = panel(account({ signed_in: false }))
    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    expect(screen.getByTestId('releases-on-switch')).toHaveTextContent('Switching away signs @alice out')
    unmount()
    panel(account({ signed_in: false, also_kept_by: ['Bot scanner'] }))
    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    expect(screen.queryByTestId('releases-on-switch')).toBeNull()
  })

  it('lists the signed-in accounts with what each can do, and chooses one', () => {
    const onChoose = vi.fn()
    panel(account(), { onChoose })
    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    expect(screen.getByRole('option', { name: '@bob (Bob) · can\'t report' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Runs as'), { target: { value: 't2' } })
    expect(onChoose).toHaveBeenCalledWith('t2')
  })

  it('offers to grant report permission for your own token only', () => {
    const { unmount } = panel(account({ can_report: false }))
    expect(screen.getByRole('link', { name: 'Grant report permission' }).getAttribute('href')).toMatch(/^\/auth\/elevate\?return_to=/)
    unmount()
    panel(account({ can_report: false, is_you: false, token_id: 't2', username: 'bob' }))
    expect(screen.queryByRole('link', { name: 'Grant report permission' })).toBeNull()
    expect(screen.getByText(/@bob can grant it by signing in/)).toBeInTheDocument()
  })

  it("shows the instance's token storage and what it means for timeline scan, with no switch of its own", () => {
    const { unmount } = panel(account())
    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    expect(screen.getByTestId('token-storage-note')).toHaveTextContent('Stored token')
    expect(screen.getByTestId('token-storage-note')).toHaveTextContent('Timeline scan keeps running after @alice signs out.')
    expect(screen.getByRole('link', { name: 'Change in Settings' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
    unmount()

    panel(account({ all_tokens_ephemeral: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    expect(screen.getByTestId('token-storage-note')).toHaveTextContent('Ephemeral (API only)')
    expect(screen.getByTestId('token-storage-note')).toHaveTextContent('runs only while @alice is signed in')
  })
})
