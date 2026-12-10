// @vitest-environment jsdom
import { useState } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TargetCheckboxes, WordBoundaryCheckbox, CustomGroupRow, AddGroupForm, DEFAULT_TARGETS, NEW_GROUP_TARGETS } from './CustomKeywordGroups.tsx'
import type { CustomKeywordGroupConfig } from '../../../shared/scanner-defaults.ts'
import * as scannerRegex from '../../../shared/scanner-regex.ts'

function group(overrides: Partial<CustomKeywordGroupConfig> = {}): CustomKeywordGroupConfig {
  return {
    id: 'g1', label: 'Gambling terms', enabled: true, score: 15,
    words: ['casino', 'betting'], targets: DEFAULT_TARGETS,
    ...overrides,
  }
}

describe('TargetCheckboxes', () => {
  it('reflects the checked state of each target', () => {
    render(<TargetCheckboxes targets={{ displayName: true, bio: false, posts: true }} onChange={vi.fn()} />)
    expect(screen.getByRole('checkbox', { name: 'Display name' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Bio' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Posts' })).toBeChecked()
  })

  it('toggles only the clicked target, preserving the others', async () => {
    const onChange = vi.fn()
    render(<TargetCheckboxes targets={DEFAULT_TARGETS} onChange={onChange} />)
    await userEvent.click(screen.getByRole('checkbox', { name: 'Bio' }))
    expect(onChange).toHaveBeenCalledWith({ displayName: true, bio: false, posts: true })
  })

  it('exposes username, email, reason, and profile fields as targetable fields, unchecked when omitted', async () => {
    const onChange = vi.fn()
    render(<TargetCheckboxes targets={{ displayName: true, bio: true, posts: true }} onChange={onChange} />)
    expect(screen.getByRole('checkbox', { name: 'Username' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Email' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Reason to join' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Profile fields' })).not.toBeChecked()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Profile fields' }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ fields: true }))
  })

  it('defaults new groups to target the signup reason and profile fields', () => {
    expect(NEW_GROUP_TARGETS.inviteRequest).toBe(true)
    expect(NEW_GROUP_TARGETS.fields).toBe(true)
  })
})

describe('WordBoundaryCheckbox', () => {
  it('reflects the checked state', () => {
    render(<WordBoundaryCheckbox wordBoundary={false} onChange={vi.fn()} />)
    expect(screen.getByRole('checkbox', { name: 'Whole words only' })).not.toBeChecked()
  })

  it('calls onChange with the flipped value on click', async () => {
    const onChange = vi.fn()
    render(<WordBoundaryCheckbox wordBoundary={true} onChange={onChange} />)
    await userEvent.click(screen.getByRole('checkbox', { name: 'Whole words only' }))
    expect(onChange).toHaveBeenCalledWith(false)
  })
})

describe('CustomGroupRow', () => {
  it('shows the group label', () => {
    render(<CustomGroupRow group={group()} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText('Gambling terms')).toBeInTheDocument()
  })

  it('calls onChange with enabled flipped when the toggle is clicked', async () => {
    const onChange = vi.fn()
    render(<CustomGroupRow group={group({ enabled: true })} onChange={onChange} onRemove={vi.fn()} />)
    await userEvent.click(screen.getAllByRole('button')[0])
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }))
  })

  it('calls onRemove when the ✕ button is clicked', async () => {
    const onRemove = vi.fn()
    render(<CustomGroupRow group={group()} onChange={vi.fn()} onRemove={onRemove} />)
    await userEvent.click(screen.getByTitle('Remove group'))
    expect(onRemove).toHaveBeenCalledOnce()
  })

  it('hides the score input and word list when the group is disabled', () => {
    render(<CustomGroupRow group={group({ enabled: false })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('pre-fills the textarea with one word per line', () => {
    render(<CustomGroupRow group={group({ words: ['casino', 'betting'] })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByRole('textbox')).toHaveValue('casino\nbetting')
  })

  it('commits parsed, trimmed, non-empty words after typing', async () => {
    const onChange = vi.fn()
    render(<CustomGroupRow group={group({ words: ['casino'] })} onChange={onChange} onRemove={vi.fn()} />)
    const textarea = screen.getByRole('textbox')
    await userEvent.clear(textarea)
    await userEvent.type(textarea, '  free money  \n\ncasino\n')
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ words: ['free money', 'casino'] }))
  })

  it('calls onChange on every keystroke so the Save button reflects dirty state immediately', async () => {
    const onChange = vi.fn()
    render(<CustomGroupRow group={group()} onChange={onChange} onRemove={vi.fn()} />)
    await userEvent.type(screen.getByRole('textbox'), 'x')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ words: ['casino', 'bettingx'] }))
  })

  it('defaults the "Whole words only" checkbox to checked when wordBoundary is omitted', () => {
    render(<CustomGroupRow group={group()} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByRole('checkbox', { name: 'Whole words only' })).toBeChecked()
  })

  it('calls onChange with wordBoundary flipped when its checkbox is clicked', async () => {
    const onChange = vi.fn()
    render(<CustomGroupRow group={group()} onChange={onChange} onRemove={vi.fn()} />)
    await userEvent.click(screen.getByRole('checkbox', { name: 'Whole words only' }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ wordBoundary: false }))
  })

  it('updates the score via onChange', async () => {
    // CustomGroupRow's score input is controlled by the `group` prop; wrap it
    // in a stateful harness so typed input actually updates the field instead
    // of reverting to the fixed prop value after every keystroke.
    function ControlledRow() {
      const [g, setG] = useState(group({ score: 15 }))
      return <CustomGroupRow group={g} onChange={setG} onRemove={vi.fn()} />
    }
    render(<ControlledRow />)
    const score = screen.getByRole('spinbutton')
    await userEvent.clear(score)
    await userEvent.type(score, '5')
    expect(score).toHaveValue(5)
  })

  it('switches to subtracting, keeping the magnitude, and back', async () => {
    function ControlledRow() {
      const [g, setG] = useState(group({ score: 15 }))
      return <><CustomGroupRow group={g} onChange={setG} onRemove={vi.fn()} /><output>{g.score}</output></>
    }
    render(<ControlledRow />)
    await userEvent.click(screen.getByRole('button', { name: 'Subtract points' }))
    expect(screen.getByRole('status')).toHaveTextContent('-15')
    expect(screen.getByText('Points off per match')).toBeInTheDocument()
    expect(screen.getByRole('spinbutton', { name: 'Points off per match' })).toHaveValue(15)
    await userEvent.click(screen.getByRole('button', { name: 'Add points' }))
    expect(screen.getByRole('status')).toHaveTextContent('15')
    expect(screen.getByRole('spinbutton', { name: 'Points per match' })).toHaveValue(15)
  })

  it('stores a typed subtract amount as a negative score, up to 1000', async () => {
    function ControlledRow() {
      const [g, setG] = useState(group({ score: -15 }))
      return <><CustomGroupRow group={g} onChange={setG} onRemove={vi.fn()} /><output>{g.score}</output></>
    }
    render(<ControlledRow />)
    const input = screen.getByRole('spinbutton', { name: 'Points off per match' })
    expect(input).toHaveAttribute('max', '1000')
    await userEvent.clear(input)
    await userEvent.type(input, '1000')
    expect(screen.getByRole('status')).toHaveTextContent('-1000')
  })

  it('clamps typed scores to the range the server accepts', async () => {
    function ControlledRow({ start }: { start: number }) {
      const [g, setG] = useState(group({ score: start }))
      return <><CustomGroupRow group={g} onChange={setG} onRemove={vi.fn()} /><output>{g.score}</output></>
    }
    const { unmount } = render(<ControlledRow start={-15} />)
    let input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    await userEvent.type(input, '99999')
    expect(screen.getByRole('status')).toHaveTextContent('-1000')
    expect(input).toHaveValue(1000) // capped while still typing, not only on blur
    unmount()

    render(<ControlledRow start={15} />)
    input = screen.getByRole('spinbutton')
    await userEvent.clear(input)
    await userEvent.type(input, '500')
    expect(screen.getByRole('status')).toHaveTextContent('100')
    expect(input).toHaveValue(100)
    await userEvent.clear(input)
    await userEvent.type(input, '0')
    expect(screen.getByRole('status')).toHaveTextContent('1')
  })

  it('caps the magnitude at 100 when switching a large subtract back to adding', async () => {
    const onChange = vi.fn()
    render(<CustomGroupRow group={group({ score: -1000 })} onChange={onChange} onRemove={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add points' }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ score: 100 }))
  })
})

describe('CustomGroupRow regex mode', () => {
  it('defaults to literal mode: "Use regex" unchecked, word-boundary chip shown', () => {
    render(<CustomGroupRow group={group()} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByRole('checkbox', { name: 'Use regex' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Whole words only' })).toBeInTheDocument()
  })

  it('turns regex mode on via onChange when the toggle is clicked', async () => {
    const onChange = vi.fn()
    render(<CustomGroupRow group={group()} onChange={onChange} onRemove={vi.fn()} />)
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use regex' }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ useRegex: true }))
  })

  it('hides "Whole words only" and shows the warning banner once regex mode is on', () => {
    render(<CustomGroupRow group={group({ useRegex: true, words: ['casino'] })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.queryByRole('checkbox', { name: 'Whole words only' })).not.toBeInTheDocument()
    expect(screen.getByText(/each line is now a pattern, not literal text/i)).toBeInTheDocument()
  })

  it('links to the RE2 syntax reference in the warning banner', () => {
    render(<CustomGroupRow group={group({ useRegex: true, words: ['casino'] })} onChange={vi.fn()} onRemove={vi.fn()} />)
    const link = screen.getByRole('link', { name: 'RE2 syntax reference' })
    expect(link).toHaveAttribute('href', 'https://github.com/google/re2/wiki/Syntax')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('shows a per-line syntax error for an invalid pattern', () => {
    render(<CustomGroupRow group={group({ useRegex: true, words: ['casino', '[unterminated'] })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText(/Line 2:/)).toBeInTheDocument()
  })

  it('warns when the pattern list is over the line-count cap, without also listing per-line issues', () => {
    const words = Array.from({ length: 31 }, (_, i) => `word${i}`)
    render(<CustomGroupRow group={group({ useRegex: true, words })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText(/31 patterns, over the limit of 30/)).toBeInTheDocument()
    expect(screen.queryByText(/Line \d+:/)).not.toBeInTheDocument()
  })

  it('warns when every line compiles alone but the combined pattern is too complex to run', () => {
    const words = Array.from({ length: 30 }, (_, i) => `[a-z0-9]{1,100}${i}`)
    render(<CustomGroupRow group={group({ useRegex: true, words })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText(/too complex to run safely/)).toBeInTheDocument()
  })

  it('warns when a regex pattern matches almost any text', () => {
    render(<CustomGroupRow group={group({ useRegex: true, words: ['.*'] })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText(/this might be too broad/i)).toBeInTheDocument()
  })

  it('does not warn for a narrow, specific pattern, and hides the sample-examples link since nothing prompts it', () => {
    render(<CustomGroupRow group={group({ useRegex: true, words: ['casino\\s+bonus'] })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.queryByText(/this might be too broad/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'View examples' })).not.toBeInTheDocument()
  })

  it('explains the displayName/bio/posts fallback when no field target is checked', () => {
    const noTargets = { displayName: false, bio: false, posts: false }
    render(<CustomGroupRow group={group({ useRegex: true, words: ['casino'], targets: noTargets })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText(/falls back to scanning Display name, Bio, Posts/)).toBeInTheDocument()
  })

  it('opens a modal listing the sample examples, reachable from the too-broad warning', async () => {
    render(<CustomGroupRow group={group({ useRegex: true, words: ['.*'], targets: { displayName: false, bio: true, posts: false } })} onChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.queryByText('Sample examples used for this check')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'View examples' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Sample examples used for this check')).toBeInTheDocument()
    expect(within(dialog).getByText('Bio')).toBeInTheDocument()
    expect(within(dialog).getByText(/software engineer who loves hiking/)).toBeInTheDocument()
    // Untargeted fields' section headings shouldn't be listed inside the modal
    // ("Username" also appears outside it, as a target chip label).
    expect(within(dialog).queryByText('Username')).not.toBeInTheDocument()
  })

  it('closes the sample-examples modal via the Close button', async () => {
    render(<CustomGroupRow group={group({ useRegex: true, words: ['.*'] })} onChange={vi.fn()} onRemove={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'View examples' }))
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByText('Sample examples used for this check')).not.toBeInTheDocument()
  })

  it('surfaces the sample-examples link from the fallback note when no target is checked, even with no match', async () => {
    const noTargets = { displayName: false, bio: false, posts: false }
    render(<CustomGroupRow group={group({ useRegex: true, words: ['casino'], targets: noTargets })} onChange={vi.fn()} onRemove={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'View examples' }))
    expect(screen.getByText(/scanner’s own fallback fields/)).toBeInTheDocument()
  })

  it('lets the admin test the pattern against sample text and reports match/no-match', async () => {
    render(<CustomGroupRow group={group({ useRegex: true, words: ['casino'] })} onChange={vi.fn()} onRemove={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Test against example text' }))
    const sampleBox = screen.getByPlaceholderText(/paste a sample/i)

    await userEvent.type(sampleBox, 'friendly local bakery')
    expect(screen.getByText('No match.')).toBeInTheDocument()

    await userEvent.clear(sampleBox)
    await userEvent.type(sampleBox, 'welcome to the casino')
    expect(screen.getByText('1 match:')).toBeInTheDocument()
  })
})

describe('AddGroupForm', () => {
  it('starts collapsed with only an "+ Add group" trigger', () => {
    render(<AddGroupForm onAdd={vi.fn()} />)
    expect(screen.getByRole('button', { name: '+ Add group' })).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('e.g. Gambling terms')).not.toBeInTheDocument()
  })

  it('expands the form on click', async () => {
    render(<AddGroupForm onAdd={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '+ Add group' }))
    expect(screen.getByPlaceholderText('e.g. Gambling terms')).toBeInTheDocument()
  })

  it('pre-checks every target, including username and email, for a new group', async () => {
    render(<AddGroupForm onAdd={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '+ Add group' }))
    for (const name of ['Display name', 'Bio', 'Posts', 'Username', 'Email']) {
      expect(screen.getByRole('checkbox', { name })).toBeChecked()
    }
  })

  it('does not re-run regex validation for keystrokes unrelated to the pattern text (label, target checkboxes)', async () => {
    const spy = vi.spyOn(scannerRegex, 'validateRegexGroup')
    render(<AddGroupForm onAdd={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '+ Add group' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use regex' }))
    await userEvent.type(screen.getByPlaceholderText(/casino/), 'casino')

    const callsAfterPattern = spy.mock.calls.length
    expect(callsAfterPattern).toBeGreaterThan(0)

    await userEvent.type(screen.getByPlaceholderText('e.g. Gambling terms'), 'Spam terms')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Bio' }))

    expect(spy.mock.calls.length).toBe(callsAfterPattern)
    spy.mockRestore()
  })

  it('disables Add group until both name and words are filled', async () => {
    render(<AddGroupForm onAdd={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: '+ Add group' }))
    expect(screen.getByRole('button', { name: 'Add group' })).toBeDisabled()
    await userEvent.type(screen.getByPlaceholderText('e.g. Gambling terms'), 'Spam terms')
    expect(screen.getByRole('button', { name: 'Add group' })).toBeDisabled()
    await userEvent.type(screen.getByPlaceholderText(/casino/), 'buy now')
    expect(screen.getByRole('button', { name: 'Add group' })).toBeEnabled()
  })

  it('submits a new group with trimmed non-empty words and default score/enabled', async () => {
    const onAdd = vi.fn()
    render(<AddGroupForm onAdd={onAdd} />)
    await userEvent.click(screen.getByRole('button', { name: '+ Add group' }))
    await userEvent.type(screen.getByPlaceholderText('e.g. Gambling terms'), '  Spam terms  ')
    await userEvent.type(screen.getByPlaceholderText(/casino/), 'buy now{Enter}  free money  {Enter}{Enter}')
    await userEvent.click(screen.getByRole('button', { name: 'Add group' }))
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({
      label: 'Spam terms',
      enabled: true,
      score: 15,
      words: ['buy now', 'free money'],
      targets: NEW_GROUP_TARGETS,
      wordBoundary: true,
    }))
  })

  it('submits wordBoundary: false when the checkbox is unchecked', async () => {
    const onAdd = vi.fn()
    render(<AddGroupForm onAdd={onAdd} />)
    await userEvent.click(screen.getByRole('button', { name: '+ Add group' }))
    await userEvent.type(screen.getByPlaceholderText('e.g. Gambling terms'), 'Spam terms')
    await userEvent.type(screen.getByPlaceholderText(/casino/), 'deals')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Whole words only' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add group' }))
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ wordBoundary: false }))
  })

  it('submits useRegex: true and omits the word-boundary chip once regex mode is toggled on', async () => {
    const onAdd = vi.fn()
    render(<AddGroupForm onAdd={onAdd} />)
    await userEvent.click(screen.getByRole('button', { name: '+ Add group' }))
    await userEvent.type(screen.getByPlaceholderText('e.g. Gambling terms'), 'Spam terms')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use regex' }))
    expect(screen.queryByRole('checkbox', { name: 'Whole words only' })).not.toBeInTheDocument()
    await userEvent.type(screen.getByPlaceholderText(/casino/), 'casino\\d*')
    await userEvent.click(screen.getByRole('button', { name: 'Add group' }))
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ useRegex: true, words: ['casino\\d*'] }))
  })

  it('collapses and clears the form after a successful submit', async () => {
    const onAdd = vi.fn()
    render(<AddGroupForm onAdd={onAdd} />)
    await userEvent.click(screen.getByRole('button', { name: '+ Add group' }))
    await userEvent.type(screen.getByPlaceholderText('e.g. Gambling terms'), 'Spam terms')
    await userEvent.type(screen.getByPlaceholderText(/casino/), 'buy now')
    await userEvent.click(screen.getByRole('button', { name: 'Add group' }))
    expect(screen.getByRole('button', { name: '+ Add group' })).toBeInTheDocument()
  })

  it('closes without calling onAdd when Cancel is clicked', async () => {
    const onAdd = vi.fn()
    render(<AddGroupForm onAdd={onAdd} />)
    await userEvent.click(screen.getByRole('button', { name: '+ Add group' }))
    await userEvent.type(screen.getByPlaceholderText('e.g. Gambling terms'), 'Spam terms')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onAdd).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '+ Add group' })).toBeInTheDocument()
  })
})
