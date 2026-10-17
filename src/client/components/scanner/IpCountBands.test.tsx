// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { IpCountRow } from './IpCountBands.tsx'
import { MAX_IP_COUNT, type IpCountBand } from '../../../shared/scanner-defaults.ts'

function renderRow(bands: IpCountBand[], onChange = vi.fn()) {
  render(<IpCountRow label="l" desc="d" filterText="" enabled onToggle={vi.fn()} bands={bands} onChange={onChange} />)
  return onChange
}

describe('IpCountRow', () => {
  it('sets and clears a tier time window', () => {
    const onChange = renderRow([{ count: 4, score: 25 }])
    const select = screen.getByRole('combobox', { name: 'Time window' })
    fireEvent.change(select, { target: { value: '1' } })
    expect(onChange).toHaveBeenLastCalledWith([{ count: 4, withinHours: 1, score: 25 }])
    fireEvent.change(select, { target: { value: '' } })
    expect(JSON.stringify(onChange.mock.lastCall?.[0])).toBe('[{"count":4,"score":25}]')
  })

  it('keeps a saved non-preset window selectable', () => {
    renderRow([{ count: 4, withinHours: 36, score: 25 }])
    expect(screen.getByRole('combobox', { name: 'Time window' })).toHaveValue('36')
    expect(screen.getByRole('option', { name: 'within 36h' })).toBeInTheDocument()
  })

  it('clamps the count and score to what the server accepts', () => {
    const onChange = renderRow([{ count: 4, score: 25 }])
    const [count, score] = screen.getAllByRole('spinbutton')
    fireEvent.change(count, { target: { value: '500' } })
    expect(onChange).toHaveBeenLastCalledWith([{ count: MAX_IP_COUNT, score: 25 }])
    fireEvent.change(score, { target: { value: '0' } })
    expect(onChange).toHaveBeenLastCalledWith([{ count: 4, score: 1 }])
    fireEvent.change(score, { target: { value: '150' } })
    expect(onChange).toHaveBeenLastCalledWith([{ count: 4, score: 100 }])
  })

  it('adds a tier that never exceeds the max count or duplicates another', () => {
    const top = renderRow([{ count: MAX_IP_COUNT, score: 10 }, { count: 2, score: 5 }])
    fireEvent.click(screen.getByRole('button', { name: '+ Add tier' }))
    expect(top.mock.lastCall?.[0][2]).toEqual({ count: 3, score: 10 })
  })

  it('flags tiers sharing a count and window, but not different windows', () => {
    renderRow([{ count: 4, score: 10 }, { count: 4, score: 20 }, { count: 4, withinHours: 1, score: 25 }])
    expect(screen.getAllByText(/same count and window/)).toHaveLength(2)
  })
})
