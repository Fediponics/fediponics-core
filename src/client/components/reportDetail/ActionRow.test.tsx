// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ActionRow from './ActionRow.tsx'

describe('ActionRow', () => {
  it('renders the label and description', () => {
    render(<ActionRow label="Suspend" description="Suspend this account" variant="destructive" onClick={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Suspend' })).toBeInTheDocument()
    expect(screen.getByText('Suspend this account')).toBeInTheDocument()
  })

  it('calls onClick when clicked', async () => {
    const onClick = vi.fn()
    render(<ActionRow label="Silence" description="Silence this account" variant="caution" onClick={onClick} />)
    await userEvent.click(screen.getByRole('button', { name: 'Silence' }))
    expect(onClick).toHaveBeenCalled()
  })

  it('disables the button when disabled is true', () => {
    render(<ActionRow label="Freeze" description="Freeze this account" variant="neutral" disabled onClick={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Freeze' })).toBeDisabled()
  })

  it('renders the already-applied message instead of a button when set', () => {
    render(
      <ActionRow
        label="Suspend"
        description="Suspend this account"
        variant="destructive"
        onClick={vi.fn()}
        alreadyAppliedMessage="Already suspended"
      />
    )
    expect(screen.getByText('Already suspended')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it.each(['neutral', 'caution', 'destructive', 'destructive-solid', 'info'] as const)(
    'renders the %s variant without throwing',
    (variant) => {
      render(<ActionRow label="Action" description="desc" variant={variant} onClick={vi.fn()} />)
      expect(screen.getByRole('button', { name: 'Action' })).toBeInTheDocument()
    }
  )
})
