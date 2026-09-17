// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ConfirmActionModal from './ConfirmActionModal.tsx'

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

  it('calls onConfirm when the Confirm button is clicked', async () => {
    const { onConfirm } = renderModal()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(onConfirm).toHaveBeenCalledOnce()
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

  it('disables both buttons and shows "Confirming…" while loading', () => {
    renderModal({ loading: true })
    expect(screen.getByRole('button', { name: 'Confirming…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  })

  it('marks report #N resolved for a non-suspend/silence action', () => {
    renderModal({ action: 'sensitive', reportId: '7' })
    expect(screen.getByText(/Mark report #7 as resolved/)).toBeInTheDocument()
  })

  it('marks all reports resolved for a suspend action instead of just the one', () => {
    renderModal({ action: 'suspend', reportId: '7' })
    expect(screen.queryByText(/Mark report #7 as resolved/)).not.toBeInTheDocument()
    expect(screen.getByText(
      (_, el) => el?.tagName === 'LI' && /Mark\s+all\s+reports against/.test(el.textContent ?? '')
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

  it('includes a warning email bullet for a local, non-spam target', () => {
    renderModal({ action: 'sensitive', isLocal: true, isSpam: false })
    expect(screen.getByText(/Send.*a warning email/)).toBeInTheDocument()
  })

  it('omits the warning email bullet for a remote account', () => {
    renderModal({ action: 'sensitive', isLocal: false, isSpam: false })
    expect(screen.queryByText(/Send.*a warning email/)).not.toBeInTheDocument()
  })

  it('omits the warning email bullet when the account is flagged as spam', () => {
    renderModal({ action: 'sensitive', isLocal: true, isSpam: true })
    expect(screen.queryByText(/Send.*a warning email/)).not.toBeInTheDocument()
  })

  it('shows no strike/resolve bullets for the "none" action', () => {
    renderModal({ action: 'none', reportId: '9' })
    expect(screen.queryByText(/Mark report #9 as resolved/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Record a strike/)).not.toBeInTheDocument()
  })

  it('uses a red confirm button for destructive actions', () => {
    renderModal({ action: 'delete' })
    expect(screen.getByRole('button', { name: 'Confirm' })).toHaveClass('bg-red-600')
  })

  it('uses an indigo confirm button for non-destructive actions', () => {
    renderModal({ action: 'warning' })
    expect(screen.getByRole('button', { name: 'Confirm' })).toHaveClass('bg-indigo-600')
  })
})
