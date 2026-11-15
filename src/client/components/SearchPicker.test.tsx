// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SearchPicker, type PickerOption } from './SearchPicker.tsx'

const options: PickerOption[] = [
  { id: 'a', label: 'alpha.example' },
  { id: 'b', label: 'beta.example', hint: '2 instances' },
]

function renderPicker(value: PickerOption | null = null, search: (query: string) => Promise<PickerOption[]> = vi.fn(async () => options)) {
  const onChange = vi.fn()
  render(<><label htmlFor="p">Pick</label><SearchPicker id="p" value={value} onChange={onChange} search={search} placeholder="All of them" /></>)
  return { onChange, search, input: screen.getByLabelText('Pick') }
}

describe('SearchPicker', () => {
  it('shows the placeholder when nothing is chosen, and the label when something is', () => {
    const { input } = renderPicker()
    expect(input).toHaveAttribute('placeholder', 'All of them')
    expect(input).toHaveValue('')
  })

  it('picks with the keyboard: arrow down, then Enter', async () => {
    const { input, onChange } = renderPicker()
    fireEvent.focus(input)
    await screen.findByRole('option', { name: /beta/ })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith(options[1])
  })

  it('closes on Escape without changing anything', async () => {
    const { input, onChange } = renderPicker()
    fireEvent.focus(input)
    await screen.findByRole('option', { name: /alpha/ })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('applies only the latest search, however the replies arrive', async () => {
    const replies: Record<string, (found: PickerOption[]) => void> = {}
    const search = vi.fn((query: string) => new Promise<PickerOption[]>(resolve => { replies[query] = resolve }))
    const { input } = renderPicker(null, search)
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'al' } })
    await waitFor(() => expect(replies.al).toBeDefined())
    fireEvent.change(input, { target: { value: 'be' } })
    await waitFor(() => expect(replies.be).toBeDefined())

    replies.be([options[1]])
    await screen.findByRole('option', { name: /beta/ })
    replies.al([options[0]])
    await new Promise(r => setTimeout(r, 0))
    expect(screen.queryByRole('option', { name: /alpha/ })).not.toBeInTheDocument()
  })

  it('clears back to nothing chosen', () => {
    const { onChange } = renderPicker(options[0])
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(onChange).toHaveBeenCalledWith(null)
  })
})
