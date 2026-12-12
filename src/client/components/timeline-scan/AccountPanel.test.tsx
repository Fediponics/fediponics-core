// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import AccountPanel, { signOutFate, type Account } from './AccountPanel.tsx'

function account(overrides: Partial<Account> = {}): Account {
  return {
    token_id: 't1', username: 'alice', can_report: true, signed_in: true, is_you: true,
    all_tokens_ephemeral: false, also_kept_by: [],
    available: [
      { id: 't1', username: 'alice', display_name: null, created_at: 1, can_report: true, is_you: true },
      { id: 't2', username: 'bob', display_name: 'Bob', created_at: 2, can_report: false, is_you: false },
    ],
    ...overrides,
  }
}

describe('signOutFate', () => {
  it('says the token is kept in store mode, and who else uses it', () => {
    expect(signOutFate(account(), 'alice', false)).toMatch(/^Kept when @alice signs out/)
    expect(signOutFate(account({ also_kept_by: ['Bot scanner'] }), 'alice', false)).toMatch(/Bot scanner also uses it\.$/)
  })

  it('says ephemeral mode deletes it, unless another feature keeps it', () => {
    expect(signOutFate(account(), 'alice', true)).toMatch(/^Deleted when @alice signs out/)
    expect(signOutFate(account({ also_kept_by: ['Bot scanner', 'Onboarding'] }), 'alice', true))
      .toMatch(/^Kept when @alice signs out, because Bot scanner and Onboarding also use it/)
  })

  it('says the bot scanner\'s Ephemeral setting deletes it whatever timeline scan says', () => {
    expect(signOutFate(account({ all_tokens_ephemeral: true }), 'alice', false)).toMatch(/bot scanner's token storage is Ephemeral/)
  })

  it('explains a chosen account whose token is gone', () => {
    const gone = account({ token_id: null, username: 'alice' })
    expect(signOutFate(gone, 'alice', true)).toMatch(/picks up their next sign-in/)
    expect(signOutFate(gone, 'alice', false)).toMatch(/Choose an account again/)
    expect(signOutFate(account({ token_id: null, username: null }), null, false)).toMatch(/^No token is stored/)
  })
})

describe('AccountPanel', () => {
  const panel = (a: Account, handlers: { onChoose?: () => void; onSetEphemeral?: () => void } = {}) => render(
    <AccountPanel account={a} chosen={a.username} ephemeral={false} busy={false}
      onChoose={handlers.onChoose ?? vi.fn()} onSetEphemeral={handlers.onSetEphemeral ?? vi.fn()} />,
  )

  it('collapses to the account and its token\'s sign-out fate when nothing needs attention', () => {
    panel(account())
    expect(screen.queryByLabelText('Runs as')).toBeNull()
    expect(screen.getByText('token kept at sign-out')).toHaveAttribute('title', expect.stringMatching(/^Kept when @alice signs out/))
    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    expect(screen.getByLabelText('Runs as')).toBeInTheDocument()
  })

  it('stays open while no account is chosen', () => {
    panel(account({ token_id: null, username: null }))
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

  it('turns its own ephemeral mode on', () => {
    const onSetEphemeral = vi.fn()
    panel(account(), { onSetEphemeral })
    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    fireEvent.click(screen.getByRole('checkbox'))
    expect(onSetEphemeral).toHaveBeenCalledWith(true)
  })
})
