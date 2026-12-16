// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MatchTierRow } from './MatchTierRow.tsx'
import { DEFAULT_ACCOUNT_SIGNALS, type MatchTier, type MatchTierSignalKey } from '../../../shared/scanner-signal-configs.ts'

function renderRow(check: { enabled: boolean; score: number; matchTiers?: MatchTier[] }, onChange = vi.fn(), signalKey: MatchTierSignalKey = 'usernameTemplate') {
  render(<MatchTierRow signalKey={signalKey} label="l" desc="d" filterText="" check={check} onChange={onChange} />)
  return onChange
}

describe('MatchTierRow', () => {
  it('uses each signal\'s own default counts', () => {
    renderRow({ enabled: true, score: 30 }, vi.fn(), 'sharedDisplayName')
    expect(screen.getAllByRole('spinbutton').map((el) => (el as HTMLInputElement).value)).toEqual(['1', '15', '2', '30'])
  })

  it('shows the default tiers (half at 2 others, full at 4) when none are saved', () => {
    renderRow({ enabled: true, score: 25 })
    expect(screen.getAllByRole('spinbutton').map((el) => (el as HTMLInputElement).value)).toEqual(['2', '13', '4', '25'])
  })

  it('saves edited tiers without changing the score', () => {
    const onChange = renderRow({ enabled: true, score: 25 })
    fireEvent.change(screen.getAllByRole('spinbutton')[3], { target: { value: '60' } })
    expect(onChange).toHaveBeenLastCalledWith({ enabled: true, score: 25, matchTiers: [{ count: 2, score: 13 }, { count: 4, score: 60 }] })
  })

  it('adds a tier above the highest one', () => {
    const onChange = renderRow({ enabled: true, score: 20, matchTiers: [{ count: 2, score: 20 }] })
    fireEvent.click(screen.getByRole('button', { name: '+ Add tier' }))
    expect(onChange).toHaveBeenLastCalledWith({ enabled: true, score: 20, matchTiers: [{ count: 2, score: 20 }, { count: 3, score: 30 }] })
  })

  it('resets saved tiers and the score they derive from, even one an older save overwrote', () => {
    // Older saves stored the top tier's score as `score`.
    const onChange = renderRow({ enabled: true, score: 80, matchTiers: [{ count: 1, score: 80 }] }, vi.fn(), 'sharedDisplayName')
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default tiers' }))
    expect(onChange).toHaveBeenLastCalledWith({ enabled: true, score: DEFAULT_ACCOUNT_SIGNALS.sharedDisplayName.score, matchTiers: null })
  })

  it('offers no reset when no tiers are saved', () => {
    renderRow({ enabled: true, score: 20 })
    expect(screen.queryByRole('button', { name: 'Reset to default tiers' })).toBeNull()
  })

  it('warns on both tiers when two share a count', () => {
    renderRow({ enabled: true, score: 30, matchTiers: [{ count: 2, score: 20 }, { count: 2, score: 30 }] })
    expect(screen.getAllByText(/another tier has the same count/)).toHaveLength(2)
  })

  it('removes a tier', () => {
    const onChange = renderRow({ enabled: true, score: 30, matchTiers: [{ count: 2, score: 20 }, { count: 50, score: 30 }] })
    fireEvent.click(screen.getAllByRole('button', { name: '✕' })[0])
    expect(onChange).toHaveBeenLastCalledWith({ enabled: true, score: 30, matchTiers: [{ count: 50, score: 30 }] })
  })

  it('offers no add once a tier is at the maximum count', () => {
    renderRow({ enabled: true, score: 30, matchTiers: [{ count: 50, score: 30 }] })
    expect(screen.queryByRole('button', { name: '+ Add tier' })).toBeNull()
    expect(screen.getByText(/already covers the most accounts/)).toBeTruthy()
  })

  it('hides the tiers while the signal is off', () => {
    renderRow({ enabled: false, score: 20 })
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0)
  })

  it('never removes the last tier', () => {
    renderRow({ enabled: true, score: 20, matchTiers: [{ count: 2, score: 20 }] })
    expect(screen.queryByRole('button', { name: '✕' })).toBeNull()
  })
})
