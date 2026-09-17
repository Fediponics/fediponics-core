// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useCommittedNumberInput } from './useCommittedNumberInput.ts'

function TestInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const { text, handleChange, handleFocus, handleBlur } = useCommittedNumberInput(value, onChange)
  return <input type="number" value={text} onChange={handleChange} onFocus={handleFocus} onBlur={handleBlur} />
}

describe('useCommittedNumberInput', () => {
  it('starts showing the given value', () => {
    render(<TestInput value={42} onChange={vi.fn()} />)
    expect(screen.getByRole('spinbutton')).toHaveValue(42)
  })

  it('commits a finite number as it is typed', () => {
    const onChange = vi.fn()
    render(<TestInput value={5} onChange={onChange} />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '9' } })
    expect(onChange).toHaveBeenCalledWith(9)
  })

  it('does not commit for a non-finite parse (e.g. 1e400 -> Infinity)', () => {
    const onChange = vi.fn()
    render(<TestInput value={5} onChange={onChange} />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '1e400' } })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('leaves the field blank instead of forcing 0 when cleared', async () => {
    render(<TestInput value={42} onChange={vi.fn()} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    expect(input).toHaveValue(null)
  })

  it('reverts to the true value on blur', async () => {
    render(<TestInput value={42} onChange={vi.fn()} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    fireEvent.blur(input)
    expect(input).toHaveValue(42)
  })

  it('does not resync while focused, even if value changes externally', async () => {
    const onChange = vi.fn()
    const { rerender } = render(<TestInput value={5} onChange={onChange} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.click(input)
    rerender(<TestInput value={99} onChange={onChange} />)
    expect(input).toHaveValue(5)
  })

  it('resyncs to an externally-changed value once blurred', async () => {
    const onChange = vi.fn()
    const { rerender } = render(<TestInput value={5} onChange={onChange} />)
    const input = screen.getByRole('spinbutton')
    await userEvent.click(input)
    rerender(<TestInput value={99} onChange={onChange} />)
    fireEvent.blur(input)
    expect(input).toHaveValue(99)
  })

  it('resyncs to an externally-changed value while unfocused', () => {
    const onChange = vi.fn()
    const { rerender } = render(<TestInput value={5} onChange={onChange} />)
    rerender(<TestInput value={99} onChange={onChange} />)
    expect(screen.getByRole('spinbutton')).toHaveValue(99)
  })
})
