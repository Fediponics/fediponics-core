// @vitest-environment jsdom
import { beforeEach, describe, it, expect, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ConfirmActionModal from './ConfirmActionModal.tsx'
import { invalidateWarningPresets } from '../lib/warningPresets.ts'

const apiFetchMock = vi.hoisted(() => vi.fn())
vi.mock('../lib/api.ts', () => ({ apiFetch: apiFetchMock, MASTODON_403: 'mastodon_403' }))

beforeEach(() => {
  invalidateWarningPresets()
  apiFetchMock.mockReset()
  apiFetchMock.mockImplementation(async () => new Response(JSON.stringify({ presets: [] })))
})

function renderModal(overrides: Partial<ComponentProps<typeof ConfirmActionModal>> = {}) {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  const utils = render(
    <ConfirmActionModal
      action="suspend"
      acct="@spammer"
      reportId="42"
      isLocal={true}
      isSpam={false}
      instanceHost="mastodon.example"
      loading={false}
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...overrides}
    />
  )
  return { ...utils, onConfirm, onCancel }
}

describe('ConfirmActionModal', () => {
  it('shows the account name in the heading', () => {
    renderModal({ acct: '@spammer' })
    expect(screen.getByRole('heading')).toHaveTextContent('@spammer')
  })

  it('calls onConfirm when the action button is clicked', async () => {
    const { onConfirm } = renderModal()
    await userEvent.click(screen.getByRole('button', { name: 'Suspend account' }))
    expect(onConfirm).toHaveBeenCalledWith({ text: '', sendEmail: true })
  })

  it('calls onCancel when the Cancel button is clicked', async () => {
    const { onCancel } = renderModal()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('calls onCancel when clicking the backdrop', async () => {
    const { onCancel, container } = renderModal()
    await userEvent.click(container.firstChild as HTMLElement)
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('does not call onCancel when clicking inside the dialog body', async () => {
    const { onCancel } = renderModal()
    await userEvent.click(screen.getByRole('heading'))
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('calls onCancel when Escape is pressed', async () => {
    const { onCancel } = renderModal()
    await userEvent.keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('keeps typed warning text on Escape or a backdrop click; only Cancel closes', async () => {
    const { onCancel, container } = renderModal()
    await userEvent.type(screen.getByRole('textbox', { name: /Custom warning/ }), 'Long explanation')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(container.firstChild as HTMLElement)
    expect(onCancel).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('notifies by default when sending a warning, even on a spam report', () => {
    renderModal({ action: 'warning', isSpam: true })
    expect(screen.getByRole('checkbox', { name: 'Notify the user (email and Mastodon notification)' })).toBeChecked()
  })

  it('disables both buttons and shows "Working…" while loading', () => {
    renderModal({ loading: true })
    expect(screen.getByRole('button', { name: 'Working…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  })

  it('marks only report #N resolved when deleting posts or warning', () => {
    renderModal({ action: 'delete', reportId: '7' })
    expect(screen.getByText(/Mark report #7 as resolved/)).toBeInTheDocument()
  })

  it('warns that marking sensitive resolves all open reports, as Mastodon does', () => {
    renderModal({ action: 'sensitive', reportId: '7' })
    expect(screen.queryByText(/Mark report #7 as resolved/)).not.toBeInTheDocument()
    expect(screen.getByText(
      (_, el) => el?.tagName === 'LI' && /Mark\s+all\s+open reports against/.test(el.textContent ?? '')
    )).toBeInTheDocument()
  })

  it('shows an error inside the modal', () => {
    renderModal({ error: 'Mastodon said no' })
    expect(screen.getByRole('dialog')).toHaveTextContent('Mastodon said no')
  })

  it('marks all reports resolved for a suspend action instead of just the one', () => {
    renderModal({ action: 'suspend', reportId: '7' })
    expect(screen.queryByText(/Mark report #7 as resolved/)).not.toBeInTheDocument()
    expect(screen.getByText(
      (_, el) => el?.tagName === 'LI' && /Mark\s+all\s+open reports against/.test(el.textContent ?? '')
    )).toBeInTheDocument()
  })

  it('mentions the 30-day deletion window only for suspend', () => {
    renderModal({ action: 'suspend' })
    expect(screen.getByText(/30 days from now/)).toBeInTheDocument()
  })

  it('does not mention the 30-day deletion window for silence', () => {
    renderModal({ action: 'silence' })
    expect(screen.queryByText(/30 days from now/)).not.toBeInTheDocument()
  })

  it('ticks the email checkbox for a local, non-spam target', () => {
    renderModal({ action: 'sensitive', isLocal: true, isSpam: false })
    expect(screen.getByRole('checkbox', { name: 'Notify the user (email and Mastodon notification)' })).toBeChecked()
  })

  it('omits the email checkbox for a remote account and never asks for email', async () => {
    const { onConfirm } = renderModal({ action: 'suspend', isLocal: false })
    expect(screen.queryByRole('checkbox', { name: 'Notify the user (email and Mastodon notification)' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Suspend account' }))
    expect(onConfirm).toHaveBeenCalledWith({ text: '', sendEmail: false })
  })

  it('leaves the email checkbox unticked when the report is spam', () => {
    renderModal({ action: 'sensitive', isLocal: true, isSpam: true })
    expect(screen.getByRole('checkbox', { name: 'Notify the user (email and Mastodon notification)' })).not.toBeChecked()
  })

  it('passes the custom warning text and email choice to onConfirm', async () => {
    const { onConfirm } = renderModal({ action: 'silence' })
    await userEvent.type(screen.getByRole('textbox', { name: /Custom warning/ }), 'Please stop')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Notify the user (email and Mastodon notification)' }))
    await userEvent.click(screen.getByRole('button', { name: 'Limit account' }))
    expect(onConfirm).toHaveBeenCalledWith({ text: 'Please stop', sendEmail: false })
  })

  it('requires text before sending a warning', async () => {
    renderModal({ action: 'warning' })
    expect(screen.getByRole('button', { name: 'Send warning' })).toBeDisabled()
    await userEvent.type(screen.getByRole('textbox', { name: /Custom warning/ }), 'hi')
    expect(screen.getByRole('button', { name: 'Send warning' })).toBeEnabled()
  })

  it('fills the warning text from a chosen preset, which stays editable', async () => {
    apiFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      presets: [{ id: 1, title: 'Spam', text: 'Your account was used for spam.' }],
    })))
    renderModal({ action: 'suspend' })
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Warning preset' }), 'Spam')
    const textbox = screen.getByRole('textbox', { name: /Custom warning/ })
    expect(textbox).toHaveValue('Your account was used for spam.')
    await userEvent.type(textbox, ' Bye.')
    expect(textbox).toHaveValue('Your account was used for spam. Bye.')
  })

  it('reloads the preset list while open when presets change', async () => {
    renderModal({ action: 'suspend' })
    await waitFor(() => expect(apiFetchMock).toHaveBeenCalledOnce())
    expect(screen.queryByRole('combobox', { name: 'Warning preset' })).not.toBeInTheDocument()

    apiFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ presets: [{ id: 1, title: 'New one', text: 'x' }] })))
    act(() => invalidateWarningPresets())
    expect(await screen.findByRole('option', { name: 'New one' })).toBeInTheDocument()
  })

  it('links to the presets page for this instance', () => {
    renderModal({ action: 'suspend' })
    expect(screen.getByRole('link', { name: /Manage presets/ })).toHaveAttribute('href', '/mastodon.example/warning_presets')
  })

  it("fills a preset's variables and flags the ones it can't fill", async () => {
    apiFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      presets: [{ id: 1, title: 'Rules', text: 'Hi {display_name}, {instance} rules:\n{rules}' }],
    })))
    renderModal({ action: 'suspend', acct: '@alice', displayName: 'Alice' })
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Warning preset' }), 'Rules')
    expect(screen.getByRole('textbox', { name: /Custom warning/ })).toHaveValue('Hi Alice, mastodon.example rules:\n{rules}')
    expect(screen.getByText(/Not filled in here: \{rules\}/)).toBeInTheDocument()
  })

  it('shows no warning fields for reversals', () => {
    renderModal({ action: 'unsuspend', reportId: undefined })
    expect(screen.queryByRole('textbox', { name: /Custom warning/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unsuspend account' })).toBeInTheDocument()
  })

  it('shows no strike/resolve bullets for the "none" action', () => {
    renderModal({ action: 'none', reportId: '9' })
    expect(screen.queryByText(/Mark report #9 as resolved/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Record a strike/)).not.toBeInTheDocument()
  })

  it('uses a red confirm button for destructive actions', () => {
    renderModal({ action: 'delete' })
    expect(screen.getByRole('button', { name: 'Delete posts' })).toHaveClass('bg-red-600')
  })

  it('uses an indigo confirm button for non-destructive actions', () => {
    renderModal({ action: 'warning' })
    expect(screen.getByRole('button', { name: 'Send warning' })).toHaveClass('bg-indigo-600')
  })
})
