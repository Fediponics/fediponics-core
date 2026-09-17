// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OrphanTokenBanner } from './OrphanTokenBanner.tsx'

describe('OrphanTokenBanner', () => {
  it('renders nothing when count is 0', () => {
    const { container } = render(<OrphanTokenBanner count={0} onClear={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when count is negative', () => {
    const { container } = render(<OrphanTokenBanner count={-1} onClear={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows singular label for count=1', () => {
    render(<OrphanTokenBanner count={1} onClear={vi.fn()} />)
    expect(screen.getByText(/1 stored token from prior sessions/)).toBeInTheDocument()
  })

  it('shows plural label for count > 1', () => {
    render(<OrphanTokenBanner count={3} onClear={vi.fn()} />)
    expect(screen.getByText(/3 stored tokens from prior sessions/)).toBeInTheDocument()
  })

  it('calls onClear when the Remove button is clicked', async () => {
    const onClear = vi.fn().mockResolvedValue(undefined)
    render(<OrphanTokenBanner count={2} onClear={onClear} />)
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(onClear).toHaveBeenCalledOnce()
  })

  it('shows "Removing…" and disables the button while clearing', async () => {
    let resolve!: () => void
    const onClear = vi.fn().mockReturnValue(new Promise<void>(r => { resolve = r }))
    render(<OrphanTokenBanner count={1} onClear={onClear} />)
    const button = screen.getByRole('button', { name: 'Remove' })
    await userEvent.click(button)
    expect(screen.getByRole('button', { name: 'Removing…' })).toBeDisabled()
    resolve()
  })
})
