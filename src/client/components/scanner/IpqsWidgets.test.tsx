// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  IpqsToggle, IpqsScoreInput, IpqsRow, IpqsGroup, IpqsSection, CountryTable, FraudBandTable,
} from './IpqsWidgets.tsx'
import type { FraudBand, CountryEntry } from '../../../shared/scanner-defaults.ts'

describe('IpqsToggle', () => {
  it('calls onToggle when clicked', async () => {
    const onToggle = vi.fn()
    render(<IpqsToggle on={false} onToggle={onToggle} />)
    await userEvent.click(screen.getByRole('button'))
    expect(onToggle).toHaveBeenCalledOnce()
  })
})

describe('IpqsScoreInput', () => {
  it('shows the current value', () => {
    render(<IpqsScoreInput value={42} onChange={vi.fn()} />)
    expect(screen.getByRole('spinbutton')).toHaveValue(42)
  })

  it('calls onChange with a number when edited', () => {
    const onChange = vi.fn()
    render(<IpqsScoreInput value={10} onChange={onChange} />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '55' } })
    expect(onChange).toHaveBeenLastCalledWith(55)
  })

  it('defaults min/max to 1/100', () => {
    render(<IpqsScoreInput value={10} onChange={vi.fn()} />)
    const input = screen.getByRole('spinbutton')
    expect(input).toHaveAttribute('min', '1')
    expect(input).toHaveAttribute('max', '100')
  })

  it('accepts a custom min, allowing zero and negative values', () => {
    const onChange = vi.fn()
    render(<IpqsScoreInput value={0} onChange={onChange} min={-100} />)
    const input = screen.getByRole('spinbutton')
    expect(input).toHaveAttribute('min', '-100')
    fireEvent.change(input, { target: { value: '-20' } })
    expect(onChange).toHaveBeenLastCalledWith(-20)
  })

  it('clearing the field leaves it blank instead of snapping back to 0', async () => {
    const onChange = vi.fn()
    render(<IpqsScoreInput value={42} onChange={onChange} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    expect(input).toHaveValue(null)
    expect(onChange).not.toHaveBeenCalledWith(0)
  })

  it('allows typing a fresh negative number after clearing, without a forced 0 in the way', async () => {
    const onChange = vi.fn()
    render(<IpqsScoreInput value={42} onChange={onChange} min={-100} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    await userEvent.type(input, '-30')
    expect(input).toHaveValue(-30)
    expect(onChange).toHaveBeenLastCalledWith(-30)
  })

  it('reverts to the last committed value on blur if left empty', async () => {
    const onChange = vi.fn()
    render(<IpqsScoreInput value={42} onChange={onChange} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    fireEvent.blur(input)
    expect(input).toHaveValue(42)
  })

  it('does not commit Infinity for input that parses to a non-finite number', () => {
    const onChange = vi.fn()
    render(<IpqsScoreInput value={42} onChange={onChange} />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '1e400' } })
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('IpqsRow — filter highlight', () => {
  it('highlights the filter match in the label', () => {
    render(<IpqsRow label="Known proxy" desc="d" enabled onToggle={() => {}} score={5} onScore={() => {}} filterText="proxy" />)
    expect(screen.getByText('proxy', { selector: 'mark' })).toBeInTheDocument()
  })
})

describe('IpqsRow', () => {
  it('shows the label and description', () => {
    render(<IpqsRow label="Bot activity" desc="IP is a bot" enabled={false} onToggle={vi.fn()} score={10} onScore={vi.fn()} />)
    expect(screen.getByText('Bot activity')).toBeInTheDocument()
    expect(screen.getByText('IP is a bot')).toBeInTheDocument()
  })

  it('hides the score input when disabled', () => {
    render(<IpqsRow label="Bot activity" desc="d" enabled={false} onToggle={vi.fn()} score={10} onScore={vi.fn()} />)
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
  })

  it('shows the score input and calls onScore when enabled', () => {
    const onScore = vi.fn()
    render(<IpqsRow label="Bot activity" desc="d" enabled score={10} onToggle={vi.fn()} onScore={onScore} />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '30' } })
    expect(onScore).toHaveBeenLastCalledWith(30)
  })

  it('calls onToggle when the toggle is clicked', async () => {
    const onToggle = vi.fn()
    render(<IpqsRow label="Bot activity" desc="d" enabled={false} onToggle={onToggle} score={10} onScore={vi.fn()} />)
    await userEvent.click(screen.getAllByRole('button')[0])
    expect(onToggle).toHaveBeenCalledOnce()
  })
})

describe('IpqsGroup', () => {
  it('hides children until expanded', async () => {
    render(<IpqsGroup label="Individual signals" note="a note">child content</IpqsGroup>)
    expect(screen.queryByText('child content')).not.toBeInTheDocument()
    expect(screen.queryByText('a note')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Individual signals/ }))
    expect(screen.getByText('child content')).toBeInTheDocument()
    expect(screen.getByText('a note')).toBeInTheDocument()
  })

  it('opens on its own when the filter matches one of its signals', () => {
    const signals = [{ label: 'VPN', desc: 'IP is a known VPN' }]
    const { rerender } = render(<IpqsGroup label="Individual signals" filterText="vpn" signals={signals}>child content</IpqsGroup>)
    expect(screen.getByText('child content')).toBeInTheDocument()
    rerender(<IpqsGroup label="Individual signals" filterText="tor exit" signals={signals}>child content</IpqsGroup>)
    expect(screen.queryByText('child content')).not.toBeInTheDocument()
  })

  it('collapses again on a second click', async () => {
    render(<IpqsGroup label="Individual signals">child content</IpqsGroup>)
    const button = screen.getByRole('button', { name: /Individual signals/ })
    await userEvent.click(button)
    await userEvent.click(button)
    expect(screen.queryByText('child content')).not.toBeInTheDocument()
  })
})

describe('IpqsSection', () => {
  it('shows the title, count, and children', () => {
    render(<IpqsSection title="IPQS Email Checks" count={5}>section child</IpqsSection>)
    expect(screen.getByText('IPQS Email Checks')).toBeInTheDocument()
    expect(screen.getByText('5')).toBeInTheDocument()
    expect(screen.getByText('section child')).toBeInTheDocument()
  })
})

describe('FraudBandTable', () => {
  const bands: FraudBand[] = [{ threshold: 75, score: 20 }]

  it('hides bands when disabled', () => {
    render(<FraudBandTable label="Email fraud score" desc="d" enabled={false} onToggle={vi.fn()} bands={bands} onChange={vi.fn()} />)
    expect(screen.queryByText('+ Add band')).not.toBeInTheDocument()
  })

  it('shows existing bands when enabled', () => {
    render(<FraudBandTable label="Email fraud score" desc="d" enabled bands={bands} onToggle={vi.fn()} onChange={vi.fn()} />)
    const spinbuttons = screen.getAllByRole('spinbutton')
    expect(spinbuttons[0]).toHaveValue(75)
    expect(spinbuttons[1]).toHaveValue(20)
  })

  it('adds a new band', async () => {
    const onChange = vi.fn()
    render(<FraudBandTable label="l" desc="d" enabled bands={bands} onToggle={vi.fn()} onChange={onChange} />)
    await userEvent.click(screen.getByText('+ Add band'))
    expect(onChange).toHaveBeenCalledWith([...bands, { threshold: 0, score: 0 }])
  })

  it('removes a band', async () => {
    const onChange = vi.fn()
    render(<FraudBandTable label="l" desc="d" enabled bands={bands} onToggle={vi.fn()} onChange={onChange} />)
    await userEvent.click(screen.getByText('✕'))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('clearing the threshold field leaves it blank instead of snapping back to 0', async () => {
    const onChange = vi.fn()
    render(<FraudBandTable label="l" desc="d" enabled bands={bands} onToggle={vi.fn()} onChange={onChange} />)
    const threshold = screen.getAllByRole('spinbutton')[0]
    await userEvent.clear(threshold)
    expect(threshold).toHaveValue(null)
    expect(onChange).not.toHaveBeenCalledWith([{ threshold: 0, score: 20 }])
  })

  it('calls onToggle when the header toggle is clicked', async () => {
    const onToggle = vi.fn()
    render(<FraudBandTable label="l" desc="d" enabled={false} bands={[]} onToggle={onToggle} onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button'))
    expect(onToggle).toHaveBeenCalledOnce()
  })
})

describe('CountryTable', () => {
  const entries: CountryEntry[] = [{ code: 'US', score: 20 }]

  it('hides entries when disabled', () => {
    render(<CountryTable label="Signup country" desc="d" enabled={false} onToggle={vi.fn()} entries={entries} onChange={vi.fn()} defaultScore={null} onDefaultScoreChange={vi.fn()} />)
    expect(screen.queryByText('+ Add country')).not.toBeInTheDocument()
  })

  it('shows the display value for an existing entry', () => {
    render(<CountryTable label="l" desc="d" enabled entries={entries} onToggle={vi.fn()} onChange={vi.fn()} defaultScore={null} onDefaultScoreChange={vi.fn()} />)
    expect(screen.getByDisplayValue('United States (US)')).toBeInTheDocument()
  })

  it('adds a blank country entry', async () => {
    const onChange = vi.fn()
    render(<CountryTable label="l" desc="d" enabled entries={entries} onToggle={vi.fn()} onChange={onChange} defaultScore={null} onDefaultScoreChange={vi.fn()} />)
    await userEvent.click(screen.getByText('+ Add country'))
    expect(onChange).toHaveBeenCalledWith([...entries, { code: '', score: 20 }])
  })

  it('removes an entry', async () => {
    const onChange = vi.fn()
    render(<CountryTable label="l" desc="d" enabled entries={entries} onToggle={vi.fn()} onChange={onChange} defaultScore={null} onDefaultScoreChange={vi.fn()} />)
    await userEvent.click(screen.getByText('✕'))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('updates the entry code once a valid "(XX)" suffix is typed', async () => {
    const onChange = vi.fn()
    render(<CountryTable label="l" desc="d" enabled entries={[{ code: '', score: 20 }]} onToggle={vi.fn()} onChange={onChange} defaultScore={null} onDefaultScoreChange={vi.fn()} />)
    const input = screen.getByPlaceholderText('Search country…')
    await userEvent.type(input, 'Canada (CA)')
    expect(onChange).toHaveBeenLastCalledWith([{ code: 'CA', score: 20 }])
  })

  it('hides the default-score input until the default toggle is on', () => {
    render(<CountryTable label="l" desc="d" enabled entries={entries} onToggle={vi.fn()} onChange={vi.fn()} defaultScore={null} onDefaultScoreChange={vi.fn()} />)
    expect(screen.getByText('Default score for all other countries')).toBeInTheDocument()
    expect(screen.getAllByRole('spinbutton')).toHaveLength(1) // just the US entry's score
  })

  it('enables the default score at 20 when its toggle is clicked', async () => {
    const onDefaultScoreChange = vi.fn()
    render(<CountryTable label="l" desc="d" enabled entries={[]} onToggle={vi.fn()} onChange={vi.fn()} defaultScore={null} onDefaultScoreChange={onDefaultScoreChange} />)
    await userEvent.click(screen.getAllByRole('button')[1]) // [0] is the section's own enable toggle
    expect(onDefaultScoreChange).toHaveBeenCalledWith(20)
  })

  it('shows and edits the default score once set', () => {
    const onDefaultScoreChange = vi.fn()
    render(<CountryTable label="l" desc="d" enabled entries={[]} onToggle={vi.fn()} onChange={vi.fn()} defaultScore={15} onDefaultScoreChange={onDefaultScoreChange} />)
    const input = screen.getByRole('spinbutton')
    expect(input).toHaveValue(15)
    fireEvent.change(input, { target: { value: '25' } })
    expect(onDefaultScoreChange).toHaveBeenLastCalledWith(25)
  })

  it('allows a negative default score, so a country can be a real-person signal', () => {
    const onDefaultScoreChange = vi.fn()
    render(<CountryTable label="l" desc="d" enabled entries={[]} onToggle={vi.fn()} onChange={vi.fn()} defaultScore={15} onDefaultScoreChange={onDefaultScoreChange} />)
    const input = screen.getByRole('spinbutton')
    expect(input).toHaveAttribute('min', '-100')
    fireEvent.change(input, { target: { value: '-10' } })
    expect(onDefaultScoreChange).toHaveBeenLastCalledWith(-10)
  })

  it('allows a negative score on a specific country entry', () => {
    const onChange = vi.fn()
    render(<CountryTable label="l" desc="d" enabled entries={entries} onToggle={vi.fn()} onChange={onChange} defaultScore={null} onDefaultScoreChange={vi.fn()} />)
    const input = screen.getByRole('spinbutton')
    expect(input).toHaveAttribute('min', '-100')
    fireEvent.change(input, { target: { value: '-30' } })
    expect(onChange).toHaveBeenLastCalledWith([{ code: 'US', score: -30 }])
  })
})
