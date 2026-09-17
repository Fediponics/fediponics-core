// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { UnconfirmedEmailRow } from './UnconfirmedEmailBands.tsx'
import type { UnconfirmedEmailBand } from '../../../shared/scanner-defaults.ts'

describe('UnconfirmedEmailRow', () => {
  const bands: UnconfirmedEmailBand[] = [{ hours: 24, score: 10 }]

  it('shows existing bands', () => {
    render(<UnconfirmedEmailRow label="l" desc="d" filterText="" enabled onToggle={vi.fn()} bands={bands} onChange={vi.fn()} maxAccountAgeDays={30} />)
    expect(screen.getByRole('spinbutton', { name: 'Period value' })).toHaveValue(1) // 24h == 1 day, sticky unit starts at "days"
  })

  it('clearing the period field leaves it blank instead of snapping to the floor value', async () => {
    const onChange = vi.fn()
    render(<UnconfirmedEmailRow label="l" desc="d" filterText="" enabled onToggle={vi.fn()} bands={bands} onChange={onChange} maxAccountAgeDays={30} />)
    const input = screen.getByRole('spinbutton', { name: 'Period value' })
    await userEvent.clear(input)
    expect(input).toHaveValue(null)
    expect(onChange).not.toHaveBeenCalledWith([{ hours: 24, score: 10 }])
  })

  it('reverts to the last committed period on blur if left empty', async () => {
    render(<UnconfirmedEmailRow label="l" desc="d" filterText="" enabled onToggle={vi.fn()} bands={bands} onChange={vi.fn()} maxAccountAgeDays={30} />)
    const input = screen.getByRole('spinbutton', { name: 'Period value' })
    await userEvent.clear(input)
    fireEvent.blur(input)
    expect(input).toHaveValue(1)
  })

  it('converts a typed value in the current unit back to hours', () => {
    const onChange = vi.fn()
    render(<UnconfirmedEmailRow label="l" desc="d" filterText="" enabled onToggle={vi.fn()} bands={bands} onChange={onChange} maxAccountAgeDays={30} />)
    const input = screen.getByRole('spinbutton', { name: 'Period value' })
    fireEvent.change(input, { target: { value: '3' } }) // 3 days
    expect(onChange).toHaveBeenCalledWith([{ hours: 72, score: 10 }])
  })
})
