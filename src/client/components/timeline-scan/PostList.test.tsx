// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PostList, { type Post } from './PostList.tsx'
import type { TimelineScanRule } from '../../../shared/timeline-scan-rules.ts'

const rules: TimelineScanRule[] = [
  { id: 'r1', name: 'phishing', enabled: true, mode: 'review', groups: [[{ field: 'text', operator: 'contains', value: 'restricted' }]], report_comment: 'auto-report: phishing', forward: true },
  { id: 'r2', name: 'mentions', enabled: true, mode: 'review', groups: [[{ field: 'mentions_count', operator: '>', value: 5 }]], report_comment: '', forward: false },
]

const post = (over: Partial<Post> = {}): Post => ({
  id: 1, status_id: '1', status_url: 'https://bad.example/@s/1', account_acct: 's@bad.example',
  text_snapshot: 'Your account is restricted', state: 'pending', report_rule_id: null, error: null, decided_by_label: null,
  decided_at: null, status_deleted_at: null, edited_at: null, created_at: Math.floor(Date.now() / 1000),
  rules: [{ rule_id: 'r1', rule_name: 'phishing', matched_group: 0 }, { rule_id: 'r2', rule_name: 'mentions', matched_group: 0 }],
  ...over,
})

describe('PostList', () => {
  it('shows a post once with every rule it matched, and reports it with an edited comment', async () => {
    const user = userEvent.setup()
    const onReport = vi.fn().mockResolvedValue(true)
    render(<PostList posts={[post()]} rules={rules} onReport={onReport} onDismiss={vi.fn()} />)

    expect(screen.getByText('Rule: phishing')).toBeInTheDocument()
    expect(screen.getByText('Rule: mentions')).toBeInTheDocument()
    expect(screen.getByText('restricted', { selector: 'mark' })).toBeInTheDocument()
    expect(screen.getByText(/Expires in 7 days/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Report…' }))
    const comment = screen.getByLabelText(/Report @s@bad.example/)
    expect(comment).toHaveValue('auto-report: phishing')
    expect(screen.getByText(/forwarded to their server/)).toBeInTheDocument()
    await user.clear(comment)
    await user.type(comment, 'Phishing')
    await user.click(screen.getByRole('button', { name: 'Send report' }))
    expect(onReport).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'Phishing')
    expect(screen.queryByRole('button', { name: 'Send report' })).not.toBeInTheDocument()
  })

  it('dismisses an undecided post, and shows who decided the others', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn().mockResolvedValue(undefined)
    render(<PostList rules={rules} onReport={vi.fn()} onDismiss={onDismiss} posts={[
      post(),
      post({ id: 2, state: 'dismissed', text_snapshot: null, decided_by_label: '@mod@home.example', decided_at: 1_700_000_000 }),
      post({ id: 3, state: 'reported', report_rule_id: 'r1' }),
    ]} />)

    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }))
    expect(screen.getByText(/Dismissed by @mod@home.example/)).toBeInTheDocument()
    expect(screen.getByText('Reported automatically by the rule “phishing”')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(1)
  })

  it('takes the report comment from the first matched rule that is switched on', async () => {
    const user = userEvent.setup()
    const withOff: TimelineScanRule[] = [{ ...rules[0], enabled: false }, { ...rules[1], report_comment: 'auto-report: mentions' }]
    render(<PostList posts={[post()]} rules={withOff} onReport={vi.fn()} onDismiss={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Report…' }))
    expect(screen.getByLabelText(/Report @s@bad.example/)).toHaveValue('auto-report: mentions')
    expect(screen.queryByText(/forwarded to their server/)).not.toBeInTheDocument()
  })

  it('offers to report a test match but not to dismiss it, as nothing is stored to mark', () => {
    render(<PostList rules={rules} onReport={vi.fn()} onDismiss={vi.fn()} posts={[post({ id: -1, source: 'test' })]} />)
    expect(screen.getByRole('button', { name: 'Report…' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
  })
})
