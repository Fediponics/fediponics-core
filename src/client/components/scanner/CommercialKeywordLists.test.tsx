// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { KeywordListRow, AddLanguageForm } from './CommercialKeywordLists.tsx'
import type { CommercialKeywordListConfig } from '../../../shared/scanner-defaults.ts'

function builtInList(overrides: Partial<CommercialKeywordListConfig> = {}): CommercialKeywordListConfig {
  return { code: 'en', label: 'English', enabled: false, score: 12, custom: null, ...overrides }
}

function customList(overrides: Partial<CommercialKeywordListConfig> = {}): CommercialKeywordListConfig {
  return { code: 'my-list', label: 'My List', enabled: true, score: 12, custom: ['foo', 'bar'], ...overrides }
}

describe('KeywordListRow — built-in list', () => {
  it('shows the label without a "custom" badge', () => {
    render(<KeywordListRow list={builtInList()} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText('English commercial keywords')).toBeInTheDocument()
    expect(screen.queryByText('custom')).not.toBeInTheDocument()
  })

  it('hides the score input and remove button while disabled', () => {
    render(<KeywordListRow list={builtInList({ enabled: false })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
    expect(screen.queryByTitle('Remove this list')).not.toBeInTheDocument()
  })

  it('does not show a remove button even when enabled (built-in lists cannot be removed)', () => {
    render(<KeywordListRow list={builtInList({ enabled: true })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.queryByTitle('Remove this list')).not.toBeInTheDocument()
  })

  it('toggles enabled when the main toggle is clicked', async () => {
    const onChange = vi.fn()
    render(<KeywordListRow list={builtInList({ enabled: false })} onChange={onChange} onRemove={vi.fn()} />)
    await userEvent.click(screen.getAllByRole('button')[0])
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }))
  })

  it('shows the default word count preview when not customized', () => {
    render(<KeywordListRow list={builtInList({ enabled: true, custom: null })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText(/Default list \(\d+ patterns\)/)).toBeInTheDocument()
  })

  it('shows a score input when enabled and calls onChange with a numeric score', () => {
    const onChange = vi.fn()
    render(<KeywordListRow list={builtInList({ enabled: true, score: 12 })} onChange={onChange} onRemove={vi.fn()} />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '25' } })
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ score: 25 }))
  })

  it('switches to a custom word list when its toggle is clicked', async () => {
    const onChange = vi.fn()
    render(<KeywordListRow list={builtInList({ enabled: true, custom: null })} onChange={onChange} onRemove={vi.fn()} />)
    expect(screen.getByText(/Default list \(\d+ patterns\)/)).toBeInTheDocument()
    const [, customWordsToggle] = screen.getAllByRole('button')
    await userEvent.click(customWordsToggle)
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ custom: expect.any(Array) }))
  })

  it('resets to default when "Reset to default" is clicked', async () => {
    const onChange = vi.fn()
    render(<KeywordListRow list={builtInList({ enabled: true, custom: ['x', 'y'] })} onChange={onChange} onRemove={vi.fn()} />)
    await userEvent.click(screen.getByText('Reset to default'))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ custom: null }))
  })

  it('commits trimmed non-empty lines from the textarea after typing', async () => {
    const onChange = vi.fn()
    render(<KeywordListRow list={builtInList({ enabled: true, custom: ['x'] })} onChange={onChange} onRemove={vi.fn()} />)
    const textarea = screen.getByRole('textbox')
    await userEvent.clear(textarea)
    await userEvent.type(textarea, '  foo  \n\nbar\n')
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ custom: ['foo', 'bar'] }))
  })

  it('calls onChange on every keystroke so the Save button reflects dirty state immediately', async () => {
    const onChange = vi.fn()
    render(<KeywordListRow list={builtInList({ enabled: true, custom: ['foo'] })} onChange={onChange} onRemove={vi.fn()} />)
    await userEvent.type(screen.getByRole('textbox'), 'x')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ custom: ['foox'] }))
  })
})

describe('KeywordListRow — custom (non-built-in) list', () => {
  it('shows a "custom" badge and a remove button', () => {
    render(<KeywordListRow list={customList()} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText('custom')).toBeInTheDocument()
    expect(screen.getByTitle('Remove this list')).toBeInTheDocument()
  })

  it('calls onRemove when the remove button is clicked', async () => {
    const onRemove = vi.fn()
    render(<KeywordListRow list={customList()} onChange={vi.fn()} onRemove={onRemove} />)
    await userEvent.click(screen.getByTitle('Remove this list'))
    expect(onRemove).toHaveBeenCalledOnce()
  })

  it('always shows the textarea, pre-filled with the words', () => {
    render(<KeywordListRow list={customList({ custom: ['foo', 'bar'] })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByRole('textbox')).toHaveValue('foo\nbar')
  })
})

describe('KeywordListRow — locked (Basic tier, no custom-list entitlement)', () => {
  it('for a built-in list, keeps the enable/score toggle editable but disables the custom-word override toggle', () => {
    render(<KeywordListRow list={builtInList({ enabled: true })} onChange={vi.fn()} onRemove={vi.fn()} locked={true} />)
    const [mainToggle, customWordsToggle] = screen.getAllByRole('button')
    expect(mainToggle).not.toBeDisabled()
    expect(customWordsToggle).toBeDisabled()
    expect(screen.getByText(/Custom lists require a plan upgrade/)).toBeInTheDocument()
  })

  it('for a built-in list already switched to custom words, disables the textarea too', () => {
    render(<KeywordListRow list={builtInList({ enabled: true, custom: ['x'] })} onChange={vi.fn()} onRemove={vi.fn()} locked={true} />)
    expect(screen.getByRole('textbox')).toBeDisabled()
  })

  it('shows the lock note only once, even when a built-in list is locked and already has a custom word override', () => {
    render(<KeywordListRow list={builtInList({ enabled: true, custom: ['x'] })} onChange={vi.fn()} onRemove={vi.fn()} locked={true} />)
    expect(screen.getAllByText(/Custom lists require a plan upgrade/)).toHaveLength(1)
  })

  it('for a non-built-in (fully custom) list, locks the whole row including the enable toggle and remove button', () => {
    render(<KeywordListRow list={customList()} onChange={vi.fn()} onRemove={vi.fn()} locked={true} />)
    const [mainToggle] = screen.getAllByRole('button')
    expect(mainToggle).toBeDisabled()
    expect(screen.getByRole('textbox')).toBeDisabled()
  })

  it('does not lock anything when unlocked', () => {
    render(<KeywordListRow list={builtInList({ enabled: true })} onChange={vi.fn()} onRemove={vi.fn()} locked={false} />)
    expect(screen.queryByText(/Custom lists require a plan upgrade/)).not.toBeInTheDocument()
    for (const btn of screen.getAllByRole('button')) expect(btn).not.toBeDisabled()
  })
})

describe('AddLanguageForm', () => {
  it('shows only the "+ Add language" trigger initially', () => {
    render(<AddLanguageForm onAdd={vi.fn()} />)
    expect(screen.getByText('+ Add language')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('e.g. Spanish')).not.toBeInTheDocument()
  })

  it('opens the form when the trigger is clicked', async () => {
    render(<AddLanguageForm onAdd={vi.fn()} />)
    await userEvent.click(screen.getByText('+ Add language'))
    expect(screen.getByPlaceholderText('e.g. Spanish')).toBeInTheDocument()
  })

  it('disables "Add list" until both a label and words are provided', async () => {
    render(<AddLanguageForm onAdd={vi.fn()} />)
    await userEvent.click(screen.getByText('+ Add language'))
    expect(screen.getByRole('button', { name: 'Add list' })).toBeDisabled()

    await userEvent.type(screen.getByPlaceholderText('e.g. Spanish'), 'Spanish')
    expect(screen.getByRole('button', { name: 'Add list' })).toBeDisabled()

    await userEvent.type(screen.getByPlaceholderText(/comprar/), 'comprar\nventa')
    expect(screen.getByRole('button', { name: 'Add list' })).not.toBeDisabled()
  })

  it('derives a slug code from the label when no code is given', async () => {
    const onAdd = vi.fn()
    render(<AddLanguageForm onAdd={onAdd} />)
    await userEvent.click(screen.getByText('+ Add language'))
    await userEvent.type(screen.getByPlaceholderText('e.g. Spanish'), 'Latin American Spanish')
    await userEvent.type(screen.getByPlaceholderText(/comprar/), 'comprar\nventa')
    await userEvent.click(screen.getByRole('button', { name: 'Add list' }))

    expect(onAdd).toHaveBeenCalledWith({
      code: 'latin-american-spanish',
      label: 'Latin American Spanish',
      enabled: true,
      score: 12,
      custom: ['comprar', 'venta'],
    })
  })

  it('uses an explicit code when provided', async () => {
    const onAdd = vi.fn()
    render(<AddLanguageForm onAdd={onAdd} />)
    await userEvent.click(screen.getByText('+ Add language'))
    await userEvent.type(screen.getByPlaceholderText('e.g. Spanish'), 'Spanish')
    await userEvent.type(screen.getByPlaceholderText('e.g. es'), 'es')
    await userEvent.type(screen.getByPlaceholderText(/comprar/), 'comprar')
    await userEvent.click(screen.getByRole('button', { name: 'Add list' }))

    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ code: 'es' }))
  })

  it('closes and resets the form on Cancel', async () => {
    render(<AddLanguageForm onAdd={vi.fn()} />)
    await userEvent.click(screen.getByText('+ Add language'))
    await userEvent.type(screen.getByPlaceholderText('e.g. Spanish'), 'Spanish')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByPlaceholderText('e.g. Spanish')).not.toBeInTheDocument()
    await userEvent.click(screen.getByText('+ Add language'))
    expect(screen.getByPlaceholderText('e.g. Spanish')).toHaveValue('')
  })
})
