// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OptionDropdown } from './OptionDropdown.tsx'

describe('OptionDropdown', () => {
  it('shows the formatted current value on the closed trigger', () => {
    render(<OptionDropdown value={3} onChange={vi.fn()} options={[1, 3, 5, 7]} formatLabel={(d) => `${d} days`} />)
    expect(screen.getByRole('button', { name: /3 days/ })).toBeInTheDocument()
  })

  it('opens to show every option formatted, with none disabled when isLocked is omitted', async () => {
    render(<OptionDropdown value={3} onChange={vi.fn()} options={[1, 3, 5, 7]} formatLabel={(d) => `${d} days`} />)
    await userEvent.click(screen.getByRole('button', { name: /3 days/ }))
    for (const d of [1, 3, 5, 7]) {
      const opt = screen.getByRole('button', { name: `${d} days` })
      expect(opt).toBeInTheDocument()
      expect(opt).not.toBeDisabled()
    }
    expect(screen.queryByText(/plan upgrade/)).not.toBeInTheDocument()
  })

  it('calls onChange and closes when an option is picked', async () => {
    const onChange = vi.fn()
    render(<OptionDropdown value={3} onChange={onChange} options={[1, 3, 5, 7]} formatLabel={(d) => `${d} days`} />)
    await userEvent.click(screen.getByRole('button', { name: /3 days/ }))
    await userEvent.click(screen.getByRole('button', { name: '7 days' }))
    expect(onChange).toHaveBeenCalledWith(7)
    expect(screen.queryByRole('button', { name: '1 days' })).not.toBeInTheDocument()
  })

  it('disables options isLocked flags, and shows lockedNote beneath the list', async () => {
    render(
      <OptionDropdown
        value={5} onChange={vi.fn()} options={[1, 5]} formatLabel={(d) => `${d} days`}
        isLocked={(d) => d < 5} lockedNote="Shorter windows require a plan upgrade."
      />
    )
    await userEvent.click(screen.getByRole('button', { name: /5 days/ }))
    expect(screen.getByRole('button', { name: '1 days' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '5 days' })).not.toBeDisabled()
    expect(screen.getByText(/Shorter windows require a plan upgrade/)).toBeInTheDocument()
  })

  it('falls back to a generic note when isLocked is set but lockedNote is not', async () => {
    render(<OptionDropdown value={5} onChange={vi.fn()} options={[1, 5]} formatLabel={(d) => `${d} days`} isLocked={(d) => d < 5} />)
    await userEvent.click(screen.getByRole('button', { name: /5 days/ }))
    expect(screen.getByText(/Some options require a plan upgrade/)).toBeInTheDocument()
  })
})
