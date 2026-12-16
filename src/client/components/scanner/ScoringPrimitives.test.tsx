// @vitest-environment jsdom
import { useState } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Highlight, Toggle, ScoreInput, SignalRow, signalAccessor, CollapsibleSection, OnOffCount } from './ScoringPrimitives.tsx'
import type { SignalCheck } from '../../../shared/scanner-signal-configs.ts'

// ScoreInput is a controlled <input>; simulating typing against a fixed
// `value` prop would fight React's re-render each keystroke. Wrap it in a
// minimal stateful harness so typed input actually updates the field.
function ControlledScoreInput({ initial }: { initial: number }) {
  const [v, setV] = useState(initial)
  return <ScoreInput value={v} onChange={setV} />
}

describe('Highlight', () => {
  it('renders plain text unchanged when there is no filter', () => {
    render(<Highlight text="hello world" />)
    expect(screen.getByText('hello world')).toBeInTheDocument()
  })

  it('does not highlight when the filter is shorter than 2 chars', () => {
    const { container } = render(<Highlight text="hello world" filter="h" />)
    expect(container.querySelector('mark')).not.toBeInTheDocument()
  })

  it('wraps the matching substring in a <mark>', () => {
    const { container } = render(<Highlight text="hello world" filter="wor" />)
    const mark = container.querySelector('mark')
    expect(mark).toHaveTextContent('wor')
  })

  it('matches case-insensitively', () => {
    const { container } = render(<Highlight text="Hello World" filter="world" />)
    expect(container.querySelector('mark')).toHaveTextContent('World')
  })
})

describe('Toggle', () => {
  it('calls onToggle when clicked', async () => {
    const onToggle = vi.fn()
    render(<Toggle on={false} onToggle={onToggle} />)
    await userEvent.click(screen.getByRole('button'))
    expect(onToggle).toHaveBeenCalledOnce()
  })

  it('applies the "on" background color when on=true', () => {
    render(<Toggle on={true} onToggle={vi.fn()} />)
    expect(screen.getByRole('button')).toHaveClass('bg-indigo-500')
  })

  it('applies the "off" background color when on=false', () => {
    render(<Toggle on={false} onToggle={vi.fn()} />)
    expect(screen.getByRole('button')).toHaveClass('bg-gray-200')
  })

  it('renders a smaller variant for size="sm"', () => {
    render(<Toggle on={true} onToggle={vi.fn()} size="sm" />)
    expect(screen.getByRole('button')).toHaveClass('h-4', 'w-7')
  })

  it('puts the title on a wrapping span, not the disabled button itself, so it still shows on hover', () => {
    // Firefox doesn't fire hover events on disabled form controls at all, so a
    // title attribute placed directly on a disabled <button> never shows there.
    render(<Toggle on={false} onToggle={vi.fn()} disabled title="Unavailable: read-only token" />)
    const button = screen.getByRole('button')
    expect(button).toBeDisabled()
    expect(button).not.toHaveAttribute('title')
    expect(button.parentElement).toHaveAttribute('title', 'Unavailable: read-only token')
  })
})

describe('ScoreInput', () => {
  it('renders the current value', () => {
    render(<ScoreInput value={42} onChange={vi.fn()} />)
    expect(screen.getByRole('spinbutton')).toHaveValue(42)
  })

  it('calls onChange with the numeric value on input', async () => {
    render(<ControlledScoreInput initial={5} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    await userEvent.type(input, '9')
    expect(input).toHaveValue(9)
  })

  it('clearing the field leaves it blank instead of snapping back to 0', async () => {
    const onChange = vi.fn()
    render(<ScoreInput value={42} onChange={onChange} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    expect(input).toHaveValue(null)
    expect(onChange).not.toHaveBeenCalledWith(0)
  })

  it('reverts to the last committed value on blur if left empty', async () => {
    render(<ControlledScoreInput initial={42} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    fireEvent.blur(input)
    expect(input).toHaveValue(42)
  })

  it('does not commit Infinity for input that parses to a non-finite number', () => {
    const onChange = vi.fn()
    render(<ScoreInput value={42} onChange={onChange} />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '1e400' } })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('never commits or clamps a non-finite number', () => {
    const onChange = vi.fn()
    render(<ScoreInput value={42} onChange={onChange} />)
    const input = screen.getByRole('spinbutton')
    // jsdom sanitizes "1e400" on a number input, so feed the handler directly.
    Object.defineProperty(input, 'value', { configurable: true, get: () => '1e400', set: () => {} })
    fireEvent.change(input)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('defaults min/max to 1/100', () => {
    render(<ScoreInput value={10} onChange={vi.fn()} />)
    const input = screen.getByRole('spinbutton')
    expect(input).toHaveAttribute('min', '1')
    expect(input).toHaveAttribute('max', '100')
  })

  it('caps typed digits at max while still typing', async () => {
    render(<ControlledScoreInput initial={5} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    await userEvent.type(input, '250')
    expect(input).toHaveValue(100)
  })

  it('caps a typed negative at a negative min, and allows typing one after clearing', async () => {
    const onChange = vi.fn()
    render(<ScoreInput value={42} onChange={onChange} min={-100} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    await userEvent.type(input, '-30')
    expect(onChange).toHaveBeenLastCalledWith(-30)
    fireEvent.change(input, { target: { value: '-500' } })
    expect(input).toHaveValue(-100)
    expect(onChange).toHaveBeenLastCalledWith(-100)
  })

  it('does not resync away from in-progress typing while focused, even if value changes underneath it', async () => {
    const onChange = vi.fn()
    const { rerender } = render(<ScoreInput value={5} onChange={onChange} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.click(input) // focus
    rerender(<ScoreInput value={99} onChange={onChange} />)
    expect(input).toHaveValue(5)
  })
})

describe('SignalRow', () => {
  it('interpolates ×N score placeholders in the description', () => {
    render(<SignalRow label="Test signal" desc="adds ×2 to score" enabled score={10} onToggle={vi.fn()} onScore={vi.fn()} />)
    expect(screen.getByText(/adds \+20 to score/)).toBeInTheDocument()
  })

  it('shows the score input only when enabled', () => {
    const { rerender } = render(<SignalRow label="L" desc="d" enabled={false} score={10} onToggle={vi.fn()} onScore={vi.fn()} />)
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
    rerender(<SignalRow label="L" desc="d" enabled={true} score={10} onToggle={vi.fn()} onScore={vi.fn()} />)
    expect(screen.getByRole('spinbutton')).toBeInTheDocument()
  })

  it('renders an optional external link', () => {
    render(<SignalRow label="L" desc="d" enabled score={1} onToggle={vi.fn()} onScore={vi.fn()} link={{ href: 'https://example.com', label: 'docs' }} />)
    expect(screen.getByRole('link', { name: 'docs' })).toHaveAttribute('href', 'https://example.com')
  })

  it('highlights the label when it matches the filter text', () => {
    const { container } = render(<SignalRow label="Suspicious TLD" desc="d" enabled score={1} onToggle={vi.fn()} onScore={vi.fn()} filterText="susp" />)
    expect(container.querySelector('mark')).toHaveTextContent('Susp')
  })

  it('shows a plain "Score" label by default', () => {
    render(<SignalRow label="L" desc="d" enabled score={10} onToggle={vi.fn()} onScore={vi.fn()} />)
    expect(screen.getByText('Score')).toBeInTheDocument()
  })

  it('shows a "− Subtracts" label instead of "Score" when subtract is true', () => {
    render(<SignalRow label="L" desc="d" enabled score={10} onToggle={vi.fn()} onScore={vi.fn()} subtract />)
    expect(screen.queryByText('Score')).not.toBeInTheDocument()
    expect(screen.getByText('− Subtracts')).toBeInTheDocument()
  })
})

describe('signalAccessor', () => {
  interface Cfg { foo: SignalCheck }
  it('reads enabled/score from the named field', () => {
    const cfg: Cfg = { foo: { enabled: true, score: 30 } }
    const access = signalAccessor(cfg, vi.fn())
    const result = access('foo')
    expect(result.enabled).toBe(true)
    expect(result.score).toBe(30)
  })

  it('onToggle flips only the enabled flag on the named field, preserving score', () => {
    const cfg: Cfg = { foo: { enabled: true, score: 30 } }
    const set = vi.fn()
    signalAccessor(cfg, set)('foo').onToggle()
    expect(set).toHaveBeenCalledWith({ foo: { enabled: false, score: 30 } })
  })

  it('onScore updates only the score, preserving enabled', () => {
    const cfg: Cfg = { foo: { enabled: true, score: 30 } }
    const set = vi.fn()
    signalAccessor(cfg, set)('foo').onScore(55)
    expect(set).toHaveBeenCalledWith({ foo: { enabled: true, score: 55 } })
  })
})

describe('CollapsibleSection', () => {
  it('starts collapsed and shows the signal count', () => {
    render(<CollapsibleSection title="Username checks" count={5}><div>child content</div></CollapsibleSection>)
    expect(screen.getByText('5')).toBeInTheDocument()
    expect(screen.queryByText('child content')).not.toBeInTheDocument()
  })

  it('shows an on/off split instead of the bare count when told how many are on', () => {
    render(<CollapsibleSection title="Username checks" count={5} on={3}><div>child content</div></CollapsibleSection>)
    expect(screen.getByText('3 on')).toBeInTheDocument()
    expect(screen.getByText('2 off')).toBeInTheDocument()
    expect(screen.getByTitle('3 on, 2 off')).toBeInTheDocument()
    expect(screen.queryByText('5')).not.toBeInTheDocument()
  })

  it('stays grey until the header is hovered, then colours on indigo and off red', () => {
    render(<OnOffCount on={3} total={5} />)
    const on = screen.getByText('3 on'), off = screen.getByText('2 off')
    expect(on).toHaveClass('text-gray-400', 'group-hover:text-indigo-600')
    expect(off).toHaveClass('text-gray-400', 'group-hover:text-red-400')
    expect(on.className).not.toMatch(/(^|\s)text-indigo/)
    expect(off.className).not.toMatch(/(^|\s)text-red/)
  })

  it('mutes the side of the split that is zero, even on hover', () => {
    const { rerender } = render(<OnOffCount on={0} total={4} />)
    expect(screen.getByText('0 on')).toHaveClass('text-gray-300')
    expect(screen.getByText('0 on').className).not.toMatch(/group-hover/)
    rerender(<OnOffCount on={4} total={4} />)
    expect(screen.getByText('0 off')).toHaveClass('text-gray-300')
    expect(screen.getByText('0 off').className).not.toMatch(/group-hover/)
  })

  it('sits inside the header button, whose `group` class drives the hover colours', () => {
    render(<CollapsibleSection title="Username checks" count={5} on={3}><div /></CollapsibleSection>)
    expect(screen.getByTitle('3 on, 2 off').closest('button')).toHaveClass('group')
  })

  it('expands on click to reveal children', async () => {
    render(<CollapsibleSection title="Username checks" count={5}><div>child content</div></CollapsibleSection>)
    await userEvent.click(screen.getByRole('button', { name: /Username checks/ }))
    expect(screen.getByText('child content')).toBeInTheDocument()
  })

  it('collapses again on a second click', async () => {
    render(<CollapsibleSection title="Username checks" count={5}><div>child content</div></CollapsibleSection>)
    const button = screen.getByRole('button', { name: /Username checks/ })
    await userEvent.click(button)
    await userEvent.click(button)
    expect(screen.queryByText('child content')).not.toBeInTheDocument()
  })

  it('auto-opens when the filter matches the section title, without a click', () => {
    render(
      <CollapsibleSection title="Username checks" count={2} filterText="username">
        <div>child content</div>
      </CollapsibleSection>
    )
    expect(screen.getByText('child content')).toBeInTheDocument()
  })

  it('auto-opens when the filter matches a signal label even if the title does not match', () => {
    render(
      <CollapsibleSection title="Email checks" count={1} filterText="disposable" signals={[{ label: 'Disposable domain' }]}>
        <div>child content</div>
      </CollapsibleSection>
    )
    expect(screen.getByText('child content')).toBeInTheDocument()
  })

  it('stays collapsed when the filter matches nothing', () => {
    render(
      <CollapsibleSection title="Email checks" count={1} filterText="zzz-no-match" signals={[{ label: 'Disposable domain' }]}>
        <div>child content</div>
      </CollapsibleSection>
    )
    expect(screen.queryByText('child content')).not.toBeInTheDocument()
  })
})
