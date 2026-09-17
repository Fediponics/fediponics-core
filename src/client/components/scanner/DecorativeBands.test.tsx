// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DecorativeScriptRow } from './DecorativeBands.tsx'
import type { DecorativeBand } from '../../../shared/scanner-defaults.ts'

describe('DecorativeScriptRow', () => {
  const bands: DecorativeBand[] = [{ threshold: 75, score: 20 }]

  it('shows existing bands', () => {
    render(<DecorativeScriptRow label="l" desc="d" filterText="" enabled onToggle={vi.fn()} bands={bands} onChange={vi.fn()} />)
    expect(screen.getByRole('spinbutton', { name: 'Decorative percent threshold' })).toHaveValue(75)
  })

  it('clearing the threshold field leaves it blank instead of snapping to the floor value', async () => {
    const onChange = vi.fn()
    render(<DecorativeScriptRow label="l" desc="d" filterText="" enabled onToggle={vi.fn()} bands={bands} onChange={onChange} />)
    const input = screen.getByRole('spinbutton', { name: 'Decorative percent threshold' })
    await userEvent.clear(input)
    expect(input).toHaveValue(null)
    expect(onChange).not.toHaveBeenCalledWith([{ threshold: 1, score: 20 }])
  })

  it('reverts to the last committed threshold on blur if left empty', async () => {
    render(<DecorativeScriptRow label="l" desc="d" filterText="" enabled onToggle={vi.fn()} bands={bands} onChange={vi.fn()} />)
    const input = screen.getByRole('spinbutton', { name: 'Decorative percent threshold' })
    await userEvent.clear(input)
    fireEvent.blur(input)
    expect(input).toHaveValue(75)
  })

  it('clamps a typed value above 100 down to 100', () => {
    const onChange = vi.fn()
    render(<DecorativeScriptRow label="l" desc="d" filterText="" enabled onToggle={vi.fn()} bands={bands} onChange={onChange} />)
    const input = screen.getByRole('spinbutton', { name: 'Decorative percent threshold' })
    fireEvent.change(input, { target: { value: '150' } })
    expect(onChange).toHaveBeenCalledWith([{ threshold: 100, score: 20 }])
  })
})
