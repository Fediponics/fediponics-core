// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IntervalSelect } from './IntervalSelect.tsx'

function renderSelect(overrides: Partial<{ value: number; options: number[]; floorMinutes: number }> = {}) {
  const props = {
    value: 10,
    onChange: vi.fn(),
    options: [5, 10, 15, 20],
    floorMinutes: 1,
    ...overrides,
  }
  const utils = render(<IntervalSelect {...props} />)
  return { ...utils, ...props }
}

describe('IntervalSelect', () => {
  it('shows the current value on the closed trigger', () => {
    renderSelect({ value: 15 })
    expect(screen.getByRole('button', { name: /15 min/ })).toBeInTheDocument()
  })

  it('opens to show every option when clicked', async () => {
    renderSelect({ options: [5, 10, 15, 20] })
    await userEvent.click(screen.getByRole('button', { name: /10 min/ }))
    for (const m of [5, 10, 15, 20]) {
      expect(screen.getByRole('button', { name: `${m} min` })).toBeInTheDocument()
    }
  })

  it('calls onChange and closes when an unlocked option is picked', async () => {
    const { onChange } = renderSelect({ value: 10, options: [5, 10, 15], floorMinutes: 1 })
    await userEvent.click(screen.getByRole('button', { name: /10 min/ }))
    await userEvent.click(screen.getByRole('button', { name: '15 min' }))
    expect(onChange).toHaveBeenCalledWith(15)
    expect(screen.queryByRole('button', { name: '5 min' })).not.toBeInTheDocument()
  })

  it('disables options below floorMinutes and leaves the rest enabled', async () => {
    renderSelect({ value: 60, options: [5, 15, 60], floorMinutes: 60 })
    await userEvent.click(screen.getByRole('button', { name: /60 min/ }))
    expect(screen.getByRole('button', { name: '5 min' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '15 min' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '60 min' })).not.toBeDisabled()
  })

  it('does not call onChange when a locked option is clicked', async () => {
    const { onChange } = renderSelect({ value: 60, options: [5, 60], floorMinutes: 60 })
    await userEvent.click(screen.getByRole('button', { name: /60 min/ }))
    await userEvent.click(screen.getByRole('button', { name: '5 min' }))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('shows the upgrade note only when at least one option is locked', async () => {
    renderSelect({ value: 60, options: [5, 60], floorMinutes: 60 })
    await userEvent.click(screen.getByRole('button', { name: /60 min/ }))
    expect(screen.getByText(/Faster intervals require a plan upgrade/)).toBeInTheDocument()
  })

  it('shows no upgrade note when nothing is locked', async () => {
    renderSelect({ value: 5, options: [5, 60], floorMinutes: 1 })
    await userEvent.click(screen.getByRole('button', { name: /5 min/ }))
    expect(screen.queryByText(/Faster intervals require a plan upgrade/)).not.toBeInTheDocument()
  })

  it('closes when clicking outside', async () => {
    render(
      <div>
        <IntervalSelect value={10} onChange={vi.fn()} options={[5, 10, 15]} floorMinutes={1} />
        <button>Outside</button>
      </div>
    )
    await userEvent.click(screen.getByRole('button', { name: /10 min/ }))
    expect(screen.getByRole('button', { name: '15 min' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Outside' }))
    expect(screen.queryByRole('button', { name: '15 min' })).not.toBeInTheDocument()
  })
})
