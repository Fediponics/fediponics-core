import { useState } from 'react'
import { formatDateTime } from '../../lib/formatDate.ts'
import { safeHref } from '../../../shared/safe-href.ts'
import {
  RULE_FIELD_LABEL, RULE_LIMITS, RULE_OPERATOR_LABEL, fieldKind, highlightRanges, highlightTerms, isRegexOperator,
  type RuleCondition, type TimelineScanRule,
} from '../../../shared/timeline-scan-rules.ts'
import { TIMELINE_SCAN_MATCH_RETENTION_DAYS } from '../../../shared/timeline-scan-retention.ts'

export type PostState = 'pending' | 'failed' | 'reported' | 'duplicate' | 'dismissed'

export interface Post {
  // Negative for a test match, which isn't stored until it's reported.
  id: number
  // Set only on a test match; stored matches come from the stream.
  source?: 'test'
  status_id: string
  status_url: string | null
  account_acct: string | null
  text_snapshot: string | null
  state: PostState
  report_rule_id: string | null
  error: string | null
  decided_by_label: string | null
  decided_at: number | null
  status_deleted_at: number | null
  edited_at: number | null
  created_at: number
  rules: { rule_id: string; rule_name: string; matched_group: number }[]
}

export const BADGE = 'text-xs px-1.5 py-0.5 rounded'

const STATE: Record<PostState, { label: string; cls: string }> = {
  pending: { label: 'To review', cls: 'bg-amber-50 text-amber-700' },
  failed: { label: 'Report failed', cls: 'bg-red-50 text-red-700' },
  reported: { label: 'Reported', cls: 'bg-green-50 text-green-700' },
  duplicate: { label: 'Account already reported', cls: 'bg-gray-100 text-gray-600' },
  dismissed: { label: 'Dismissed', cls: 'bg-gray-100 text-gray-600' },
}

function describeCondition(c: RuleCondition): string {
  if (fieldKind(c.field) === 'boolean') return `${RULE_FIELD_LABEL[c.field]}: ${c.value === 1 ? 'yes' : 'no'}`
  const value = isRegexOperator(c.operator) ? `/${c.value}/` : typeof c.value === 'string' ? `“${c.value}”` : c.value
  return `${RULE_FIELD_LABEL[c.field]} ${RULE_OPERATOR_LABEL[c.operator]} ${value}`
}

export function describeGroups(groups: RuleCondition[][]): string {
  const parts = groups.map((g) => g.map(describeCondition).join(' and '))
  return parts.length > 1 ? parts.map((p) => `(${p})`).join(' or ') : parts[0] ?? ''
}

function Highlighted({ text, terms }: { text: string; terms: string[] }) {
  const parts: React.ReactNode[] = []
  let at = 0
  for (const [start, end] of highlightRanges(text, terms)) {
    parts.push(text.slice(at, start), <mark key={start} className="bg-yellow-100 text-gray-900 rounded px-0.5">{text.slice(start, end)}</mark>)
    at = end
  }
  parts.push(text.slice(at))
  return <>{parts}</>
}

const at = (unix: number) => formatDateTime(new Date(unix * 1000))

function decision(p: Post, ruleName: (id: string) => string | undefined): string | null {
  const by = p.decided_by_label ? ` by ${p.decided_by_label}` : ''
  const when = p.decided_at ? ` · ${at(p.decided_at)}` : ''
  if (p.state === 'dismissed') return `Dismissed${by}${when}`
  if (p.state !== 'reported') return null
  if (p.decided_by_label) return `Reported${by}${when}`
  const rule = p.report_rule_id ? ruleName(p.report_rule_id) : undefined
  return rule ? `Reported automatically by the rule “${rule}”` : 'Reported automatically'
}

function expiresIn(p: Post): string {
  const days = Math.ceil((p.created_at + TIMELINE_SCAN_MATCH_RETENTION_DAYS * 86400 - Date.now() / 1000) / 86400)
  return days <= 1 ? 'Expires within a day' : `Expires in ${days} days`
}

// The matched groups come from the rules as they are now, so a deleted rule shows only its name.
export default function PostList({ posts, rules, onReport, onDismiss, hidePendingBadge = false }: {
  posts: Post[]
  rules: TimelineScanRule[]
  onReport: (p: Post, comment: string) => Promise<boolean>
  onDismiss: (p: Post) => Promise<void>
  // Set when the list is already filtered to posts waiting for review.
  hidePendingBadge?: boolean
}) {
  // The post whose report is being written, and its comment.
  const [draft, setDraft] = useState<{ id: number; comment: string } | null>(null)
  const [busy, setBusy] = useState<number | null>(null)
  const ruleById = (id: string) => rules.find((r) => r.id === id)
  // The rule a report takes its comment and forwarding from: the first matched that's switched on, as the server does.
  const firstRule = (p: Post) => {
    const matched = p.rules.flatMap((m) => rules.filter((r) => r.id === m.rule_id))
    return matched.find((r) => r.enabled) ?? matched[0]
  }

  const act = async (p: Post, fn: () => Promise<void>) => {
    setBusy(p.id)
    try { await fn() } finally { setBusy(null) }
  }
  const send = (p: Post) => act(p, async () => {
    if (draft && await onReport(p, draft.comment.trim())) setDraft(null)
  })

  return (
    <ul className="divide-y divide-gray-100">
      {posts.map((p) => {
        const href = p.status_url ? safeHref(p.status_url) : null
        const groups = p.rules.map((m) => ({ m, group: ruleById(m.rule_id)?.groups[m.matched_group] }))
        const terms = p.text_snapshot ? groups.flatMap(({ group }) => (group ? highlightTerms(group, p.text_snapshot!) : [])) : []
        const undecided = p.state === 'pending' || p.state === 'failed'
        const canAct = undecided && !p.status_deleted_at && p.account_acct !== null
        const decided = decision(p, (id) => ruleById(id)?.name ?? p.rules.find((m) => m.rule_id === id)?.rule_name)
        return (
          <li key={p.id} className="px-4 py-3.5 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {!(hidePendingBadge && p.state === 'pending') && <span className={`${BADGE} ${STATE[p.state].cls}`}>{STATE[p.state].label}</span>}
              <span className="text-sm font-medium text-gray-900 break-all">@{p.account_acct ?? 'unknown'}</span>
              {p.status_deleted_at && <span className="text-xs text-gray-400">post deleted</span>}
              {p.edited_at && !p.status_deleted_at && <span className="text-xs text-gray-400">edited</span>}
              <span className="ml-auto text-xs text-gray-400 whitespace-nowrap">{at(p.created_at)}</span>
            </div>
            {p.text_snapshot && (
              <p className="text-sm leading-relaxed text-gray-900 break-words line-clamp-3"><Highlighted text={p.text_snapshot} terms={terms} /></p>
            )}
            {p.state === 'dismissed' && <p className="text-xs text-gray-400">The post's text was removed when it was dismissed.</p>}
            {p.error && undecided && <p className="text-xs text-red-600">{p.error}</p>}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
              {groups.map(({ m, group }) => (
                <span key={m.rule_id} className="inline-flex items-center gap-1.5">
                  <span className={`${BADGE} bg-indigo-50 text-indigo-600`}>Rule: {m.rule_name}</span>
                  {group && describeGroups([group])}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {href && <a href={href} target="_blank" rel="noopener noreferrer" className="text-xs text-indigo-600 hover:underline">View post</a>}
              {decided && <span className="text-xs text-gray-400">{decided}</span>}
              {undecided && p.source !== 'test' && !p.status_deleted_at && <span className="text-xs text-gray-400">{expiresIn(p)}</span>}
              {canAct && draft?.id !== p.id && (
                <div className="ml-auto flex gap-1.5">
                  <button type="button" disabled={busy !== null}
                    onClick={() => setDraft({ id: p.id, comment: firstRule(p)?.report_comment || `auto-report: ${firstRule(p)?.name ?? p.rules[0]?.rule_name ?? 'timeline scan'}` })}
                    className="px-2.5 py-1 text-xs font-medium text-indigo-700 border border-indigo-200 rounded hover:bg-indigo-50 disabled:opacity-50">
                    {p.state === 'failed' ? 'Retry report…' : 'Report…'}
                  </button>
                  {p.source !== 'test' && (
                    <button type="button" disabled={busy !== null} onClick={() => act(p, () => onDismiss(p))}
                      title="Not spam: removes it from the queue, and its text"
                      className="px-2.5 py-1 text-xs text-gray-500 rounded hover:bg-gray-100 hover:text-gray-800 disabled:opacity-50">
                      {busy === p.id ? 'Dismissing…' : 'Dismiss'}
                    </button>
                  )}
                </div>
              )}
            </div>
            {draft?.id === p.id && (
              <div className="border border-indigo-200 bg-indigo-50/50 rounded-lg p-3 space-y-2">
                <label htmlFor={`report-comment-${p.id}`} className="block text-xs font-medium text-gray-600">
                  Report @{p.account_acct} to your moderators, with this comment
                </label>
                <textarea id={`report-comment-${p.id}`} rows={2} maxLength={RULE_LIMITS.reportComment} value={draft.comment}
                  onChange={(e) => setDraft({ id: p.id, comment: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-gray-200 rounded text-sm bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400 resize-none" />
                <p className="text-xs text-gray-400">
                  The post is attached{firstRule(p)?.forward ? ', and the report is forwarded to their server' : ''}. Up to {RULE_LIMITS.reportComment} characters.
                </p>
                <div className="flex gap-2">
                  <button type="button" onClick={() => send(p)} disabled={busy !== null || !draft.comment.trim()}
                    className="px-3 py-1.5 bg-indigo-600 text-white text-xs rounded hover:bg-indigo-700 disabled:opacity-50">
                    {busy === p.id ? 'Sending…' : 'Send report'}
                  </button>
                  <button type="button" onClick={() => setDraft(null)} disabled={busy !== null}
                    className="px-3 py-1.5 border border-gray-200 text-xs rounded hover:bg-gray-50 disabled:opacity-50">
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
