// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import RuleEditor, { emptyRule, type RuleDraft } from './RuleEditor.tsx'

describe('RuleEditor', () => {
  it('explains how plain text conditions are compared, and patterns separately', async () => {
    const user = userEvent.setup()
    render(<RuleEditor initial={emptyRule()} scope="all" onSave={vi.fn()} onCancel={() => {}} />)
    expect(screen.getByText(/Not case-sensitive\. Lookalike letters/)).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Condition operator'), 'matches')
    expect(screen.queryByText(/Lookalike letters/)).not.toBeInTheDocument()
    expect(screen.getByText(/Regular expression \(RE2\), not case-sensitive/)).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Condition field'), 'mentions_count')
    expect(screen.queryByText(/case-sensitive/)).not.toBeInTheDocument()
  })

  it('builds an OR of AND groups and saves it', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn<(r: RuleDraft) => Promise<void>>().mockResolvedValue()
    render(<RuleEditor initial={emptyRule()} scope="all" onSave={onSave} onCancel={() => {}} />)

    await user.type(screen.getByLabelText('Rule name'), 'Phishing')
    await user.type(screen.getAllByLabelText('Condition value')[0], 'temporarily restricted')
    await user.click(screen.getByRole('button', { name: '+ AND condition' }))
    await user.selectOptions(screen.getAllByLabelText('Condition field')[1], 'mentions_count')
    await user.clear(screen.getAllByLabelText('Condition value')[1])
    await user.type(screen.getAllByLabelText('Condition value')[1], '10')
    await user.click(screen.getByRole('button', { name: '+ OR group' }))
    await user.type(screen.getAllByLabelText('Condition value')[2], 'vorübergehend eingeschränkt')
    expect(screen.queryByLabelText('Report comment')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save rule' }))

    expect(onSave).toHaveBeenCalledWith({
      name: 'Phishing',
      enabled: true,
      mode: 'review',
      forward: false,
      report_comment: '',
      groups: [
        [
          { field: 'text', operator: 'contains', value: 'temporarily restricted' },
          { field: 'mentions_count', operator: '>', value: 10 },
        ],
        [{ field: 'text', operator: 'contains', value: 'vorübergehend eingeschränkt' }],
      ],
    })
  })

  it('offers reports only once the rule has checked enough posts, and says why not', async () => {
    const user = userEvent.setup()
    const initial: RuleDraft = { ...emptyRule(), name: 'Phishing', groups: [[{ field: 'text', operator: 'contains', value: 'restricted' }]] }
    const reportOption = () => screen.getByRole('option', { name: /Report automatically/ }) as HTMLOptionElement

    const { unmount } = render(<RuleEditor initial={initial} scope="all"onSave={vi.fn()} onCancel={() => {}} />)
    expect(reportOption().disabled).toBe(true)
    expect(screen.getByText(/checked 0 of the 200 posts needed/)).toBeInTheDocument()
    unmount()

    const onSave = vi.fn<(r: RuleDraft) => Promise<void>>().mockResolvedValue()
    render(<RuleEditor initial={initial} scope="all"stats={{ posts_checked: 300, posts_matched: 3 }} onSave={onSave} onCancel={() => {}} />)
    expect(reportOption().disabled).toBe(false)
    await user.selectOptions(screen.getByLabelText('When a post matches'), 'report')
    await user.type(screen.getByLabelText('Report comment'), 'auto-report: phishing')
    // Spacing that saving trims away is no change to the conditions.
    await user.type(screen.getAllByLabelText('Condition value')[0], ' ')
    expect(screen.getByLabelText('When a post matches')).toHaveValue('report')
    await user.click(screen.getByRole('button', { name: 'Save rule' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ mode: 'report', report_comment: 'auto-report: phishing' }))

    // Changing the conditions takes away the counts behind it, and the rule off report.
    await user.type(screen.getAllByLabelText('Condition value')[0], 'x')
    expect(reportOption().disabled).toBe(true)
    expect(screen.getByLabelText('When a post matches')).toHaveValue('review')
  })

  it('takes a rule off report when fresh counts make it broad, and notices a save made elsewhere', async () => {
    const user = userEvent.setup()
    const initial: RuleDraft = {
      ...emptyRule(), name: 'Phishing', groups: [[{ field: 'text', operator: 'contains', value: 'restricted' }]], updated_at: 100,
    }
    const editor = (stats: { posts_checked: number; posts_matched: number }, live = initial) =>
      <RuleEditor initial={live} stats={stats} scope="all" onSave={vi.fn()} onCancel={() => {}} />
    const { rerender } = render(editor({ posts_checked: 300, posts_matched: 3 }))
    await user.selectOptions(screen.getByLabelText('When a post matches'), 'report')
    rerender(editor({ posts_checked: 400, posts_matched: 12 }))
    expect(screen.getByLabelText('When a post matches')).toHaveValue('review')

    expect(screen.queryByText(/Someone else saved this rule/)).not.toBeInTheDocument()
    rerender(editor({ posts_checked: 0, posts_matched: 0 }, { ...initial, groups: [[{ field: 'has_poll', operator: '=', value: 1 }]], updated_at: 105 }))
    expect(screen.getByText(/Someone else saved this rule/)).toBeInTheDocument()
    // The draft is still the rule as opened.
    expect(screen.getAllByLabelText('Condition value')[0]).toHaveValue('restricted')
  })

  it('dry runs the conditions on recent posts, and lets a narrow rule report on the strength of it', async () => {
    const user = userEvent.setup()
    const initial: RuleDraft = { ...emptyRule(), name: 'Phishing', groups: [[{ field: 'text', operator: 'contains', value: 'restricted' }]] }
    const reportOption = () => screen.getByRole('option', { name: /Report automatically/ }) as HTMLOptionElement
    const onDryRun = vi.fn()
      .mockResolvedValueOnce({ posts_checked: 200, posts_matched: 12, examples: [] })
      .mockResolvedValueOnce({ posts_checked: 200, posts_matched: 1, examples: [] })

    const { unmount } = render(<RuleEditor initial={initial} scope="all"onSave={vi.fn()} onCancel={() => {}} />)
    expect(screen.getByRole('button', { name: /Dry run on recent posts/ })).toBeDisabled()
    expect(screen.getByText(/Choose the account timeline scan runs as/)).toBeInTheDocument()
    unmount()

    render(<RuleEditor initial={initial} scope="all"onSave={vi.fn()} onCancel={() => {}} onDryRun={onDryRun} />)
    await user.click(screen.getByRole('button', { name: /Dry run on recent posts/ }))
    expect(await screen.findByText(/Matched 12 of 200 recent public posts \(6%\)\. Over the limit/)).toBeInTheDocument()
    expect(reportOption().disabled).toBe(true)
    expect(screen.getByText(/matched 6% of the posts it checked/)).toBeInTheDocument()

    await user.type(screen.getAllByLabelText('Condition value')[0], ' account')
    expect(screen.getByText(/The conditions changed since the last dry run/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Dry run on recent posts/ }))
    expect(await screen.findByText(/Matched 1 of 200 recent public posts \(0\.5%\)\. Narrow enough to report/)).toBeInTheDocument()
    expect(onDryRun).toHaveBeenLastCalledWith([[{ field: 'text', operator: 'contains', value: 'restricted account' }]])
    expect(reportOption().disabled).toBe(false)
  })

  it('shows the matches of a broad dry run, and lets a moderator accept them as spam', async () => {
    const user = userEvent.setup()
    const initial: RuleDraft = { ...emptyRule(), name: 'Wave', groups: [[{ field: 'text', operator: 'contains', value: 'free crypto' }]] }
    const reportOption = () => screen.getByRole('option', { name: /Report automatically/ }) as HTMLOptionElement
    const onDryRun = vi.fn().mockResolvedValue({
      posts_checked: 200, posts_matched: 30,
      examples: [{ acct: 'spam@bad.example', url: 'javascript:alert(1)', text: 'free crypto now' }],
    })
    const onSave = vi.fn<(r: RuleDraft) => Promise<void>>().mockResolvedValue()
    render(<RuleEditor initial={initial} scope="all"onSave={onSave} onCancel={() => {}} onDryRun={onDryRun} />)

    await user.click(screen.getByRole('button', { name: /Dry run on recent posts/ }))
    expect(await screen.findByText('free crypto now')).toBeInTheDocument()
    expect(screen.getByText('@spam@bad.example')).toBeInTheDocument()
    // A link from another server is only shown when it's http(s).
    expect(screen.queryByRole('link', { name: 'open' })).not.toBeInTheDocument()
    expect(reportOption().disabled).toBe(true)

    await user.click(screen.getByRole('checkbox', { name: /they're spam, so let it report anyway/ }))
    expect(reportOption().disabled).toBe(false)
    await user.selectOptions(screen.getByLabelText('When a post matches'), 'report')
    await user.type(screen.getByLabelText('Report comment'), 'crypto wave')
    await user.click(screen.getByRole('button', { name: 'Save rule' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ mode: 'report', accept_broad: true }))

    // New conditions take the acceptance back.
    await user.type(screen.getAllByLabelText('Condition value')[0], '!')
    expect(screen.getByLabelText('When a post matches')).toHaveValue('review')
  })

  it('shows why the server refused to save', async () => {
    const user = userEvent.setup()
    const initial: RuleDraft = { ...emptyRule(), name: 'Phishing', groups: [[{ field: 'text', operator: 'contains', value: 'restricted' }]] }
    const onSave = vi.fn().mockRejectedValue(new Error('Dry run it first: it has checked 0 of the 200 live posts needed.'))
    render(<RuleEditor initial={initial} scope="all"onSave={onSave} onCancel={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Save rule' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Dry run it first')
  })

  it('warns that new conditions put a reporting rule back to review only', async () => {
    const user = userEvent.setup()
    const initial: RuleDraft = {
      ...emptyRule(), name: 'Phishing', mode: 'report', report_comment: 'spam', groups: [[{ field: 'text', operator: 'contains', value: 'restricted' }]],
    }
    render(<RuleEditor initial={initial} scope="all"stats={{ posts_checked: 300, posts_matched: 3 }} onSave={vi.fn()} onCancel={() => {}} />)
    expect(screen.queryByText(/back to review only/)).not.toBeInTheDocument()
    await user.type(screen.getAllByLabelText('Condition value')[0], 'x')
    expect(screen.getByText(/saving puts this rule back to review only/)).toBeInTheDocument()
  })

  it('lets a moderator keep a reporting rule reporting when its new conditions are broad but spam', async () => {
    const user = userEvent.setup()
    const initial: RuleDraft = {
      ...emptyRule(), name: 'Wave', mode: 'report', report_comment: 'spam', groups: [[{ field: 'text', operator: 'contains', value: 'crypto' }]],
    }
    const onDryRun = vi.fn().mockResolvedValue({ posts_checked: 200, posts_matched: 30, examples: [] })
    const onSave = vi.fn<(r: RuleDraft) => Promise<void>>().mockResolvedValue()
    render(<RuleEditor initial={initial} scope="all"stats={{ posts_checked: 300, posts_matched: 3 }} onSave={onSave} onCancel={() => {}} onDryRun={onDryRun} />)
    await user.type(screen.getAllByLabelText('Condition value')[0], ' now')
    await user.click(screen.getByRole('button', { name: /Dry run on recent posts/ }))
    expect(await screen.findByText(/saving puts this rule back to review only\. It matched 15%/)).toBeInTheDocument()

    await user.click(screen.getByRole('checkbox', { name: /they're spam, so let it report anyway/ }))
    expect(screen.queryByText(/back to review only/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save rule' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ mode: 'report', accept_broad: true }))
  })

  it('stops trusting a dry run once the scope changes or the server has let it go', async () => {
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const initial: RuleDraft = { ...emptyRule(), name: 'Phishing', groups: [[{ field: 'text', operator: 'contains', value: 'restricted' }]] }
      const reportOption = () => screen.getByRole('option', { name: /Report automatically/ }) as HTMLOptionElement
      const onDryRun = vi.fn().mockResolvedValue({ posts_checked: 200, posts_matched: 1, examples: [] })
      const props = { initial, onSave: vi.fn(), onCancel: () => {}, onDryRun }
      const { rerender } = render(<RuleEditor {...props} scope="all" />)
      await user.click(screen.getByRole('button', { name: /Dry run on recent posts/ }))
      expect(await screen.findByText(/Narrow enough to report/)).toBeInTheDocument()
      expect(reportOption().disabled).toBe(false)

      rerender(<RuleEditor {...props} scope="remote" />)
      expect(screen.getByText(/Which posts timeline scan checks changed since the last dry run/)).toBeInTheDocument()
      expect(reportOption().disabled).toBe(true)

      rerender(<RuleEditor {...props} scope="all" />)
      expect(reportOption().disabled).toBe(false)
      act(() => { vi.advanceTimersByTime(60 * 60_000 + 1) })
      expect(screen.getByText(/The last dry run is over an hour old/)).toBeInTheDocument()
      expect(reportOption().disabled).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says when the dry run read every recent post there was and still fell short', async () => {
    const user = userEvent.setup()
    const initial: RuleDraft = { ...emptyRule(), name: 'Quiet', groups: [[{ field: 'text', operator: 'contains', value: 'spam' }]] }
    const onDryRun = vi.fn().mockResolvedValue({ posts_checked: 140, posts_matched: 0, examples: [] })
    render(<RuleEditor initial={initial} scope="all"onSave={vi.fn()} onCancel={() => {}} onDryRun={onDryRun} />)
    await user.click(screen.getByRole('button', { name: /Dry run on recent posts/ }))
    expect(await screen.findByText(/all the recent public posts that could be read, short of the 200 needed/)).toBeInTheDocument()
  })

  it('drops a group when its last condition is removed, and shows a save error', async () => {
    const user = userEvent.setup()
    const initial: RuleDraft = { ...emptyRule(), groups: [[{ field: 'has_poll', operator: '=', value: 1 }], [{ field: 'is_bot', operator: '=', value: 1 }]] }
    const onSave = vi.fn().mockRejectedValue(new Error('groups must be 1–10 groups'))
    render(<RuleEditor initial={initial} scope="all"onSave={onSave} onCancel={() => {}} />)

    expect(screen.getByText('or')).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Remove condition' })[0])
    expect(screen.queryByText('or')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save rule' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('groups must be 1–10 groups')
  })
})
