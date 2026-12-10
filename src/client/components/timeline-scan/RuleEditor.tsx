import { useEffect, useId, useState } from 'react'
import {
  BROAD_RULE_MIN_CHECKED, BROAD_RULE_SHARE, DRY_RUN_SAMPLE_MS, RULE_FIELDS, RULE_FIELD_LABEL, RULE_LIMITS, RULE_OPERATOR_LABEL,
  conditionsKey, defaultCondition, fieldKind, isRegexOperator, operatorsFor, regexProblem, reportBlocker, resolveRuleMode, sharePercent,
  type RuleCondition, type RuleField, type RuleMode, type RuleOperator, type RuleStats, type ScanScope, type TimelineScanRule,
} from '../../../shared/timeline-scan-rules.ts'
import { safeHref } from '../../../shared/safe-href.ts'

// updated_at: the saved version an edit started from, sent so a save in between is a conflict.
// accept_broad: a moderator checked a broad rule's matches and they're spam (see resolveRuleMode).
export type RuleDraft = Omit<TimelineScanRule, 'id'> & { updated_at?: number; accept_broad?: boolean }

export interface DryRunResult extends RuleStats {
  // A few of the matches, to see what the share is made of.
  examples: { acct: string | null; url: string | null; text: string }[]
}

const NO_COUNTS: RuleStats = { posts_checked: 0, posts_matched: 0 }

export function emptyRule(): RuleDraft {
  return { name: '', enabled: true, mode: 'review', groups: [[defaultCondition()]], report_comment: '', forward: false }
}

const SELECT = 'px-2 py-1 text-xs border border-gray-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400'
const INPUT = 'w-full px-2.5 py-1.5 border border-gray-200 rounded text-sm bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400'
const LABEL = 'block text-xs font-medium text-gray-600 mb-1'

const VALUE_PLACEHOLDER: Partial<Record<RuleField, string>> = {
  text: 'e.g. temporarily restricted',
  link_domain: 'e.g. share.google',
  language: 'e.g. de',
  account_domain: 'e.g. spam.example',
}

const PATTERN_PLACEHOLDER: Partial<Record<RuleField, string>> = {
  text: 'e.g. verif(y|ication).{0,30}account',
  link_domain: 'e.g. ^[a-z0-9]{10,}\\.(xyz|top)$',
  account_domain: 'e.g. ^mstdn\\d+\\.',
}

function ConditionRow({ condition, onChange, onRemove }: {
  condition: RuleCondition; onChange: (c: RuleCondition) => void; onRemove: () => void
}) {
  const kind = fieldKind(condition.field)
  const pattern = isRegexOperator(condition.operator)
  const problem = pattern && String(condition.value).trim() ? regexProblem(String(condition.value)) : null
  return (
    <div>
    <div className="flex flex-wrap items-center gap-1.5">
      <select aria-label="Condition field" value={condition.field} className={SELECT}
        onChange={(e) => onChange(defaultCondition(e.target.value as RuleField))}>
        {RULE_FIELDS.map((f) => <option key={f} value={f}>{RULE_FIELD_LABEL[f]}</option>)}
      </select>
      {kind === 'boolean' ? (
        <select aria-label="Condition value" value={condition.value} className={SELECT}
          onChange={(e) => onChange({ ...condition, value: Number(e.target.value) })}>
          <option value={1}>Yes</option>
          <option value={0}>No</option>
        </select>
      ) : (
        <>
          <select aria-label="Condition operator" value={condition.operator} className={SELECT}
            onChange={(e) => onChange({ ...condition, operator: e.target.value as RuleOperator })}>
            {operatorsFor(condition.field).map((op) => <option key={op} value={op}>{RULE_OPERATOR_LABEL[op]}</option>)}
          </select>
          {kind === 'numeric' ? (
            <input type="number" aria-label="Condition value" min={0} step={1} value={condition.value}
              onChange={(e) => onChange({ ...condition, value: Math.max(0, Math.round(Number(e.target.value))) })}
              className="w-16 px-2 py-1 border border-gray-200 rounded text-xs text-center focus:outline-none focus:ring-1 focus:ring-indigo-400" />
          ) : (
            <input type="text" aria-label="Condition value" value={String(condition.value)} maxLength={RULE_LIMITS.textValue}
              placeholder={(pattern ? PATTERN_PLACEHOLDER : VALUE_PLACEHOLDER)[condition.field]}
              aria-invalid={problem !== null}
              onChange={(e) => onChange({ ...condition, value: e.target.value })}
              className={`flex-1 min-w-40 px-2 py-1 border rounded text-xs focus:outline-none focus:ring-1 focus:ring-indigo-400 ${pattern ? 'font-mono' : ''} ${problem ? 'border-red-300' : 'border-gray-200'}`} />
          )}
        </>
      )}
      <button type="button" onClick={onRemove} className="text-gray-400 hover:text-red-600 px-1" aria-label="Remove condition">✕</button>
    </div>
    {problem
      ? <p className="text-xs text-red-600 mt-0.5">Pattern error: {problem}</p>
      : pattern ? <p className="text-xs text-gray-400 mt-0.5">Regular expression (RE2), not case-sensitive. Lookarounds and backreferences aren't supported.</p>
        : condition.field === 'text' && (
          <p className="text-xs text-gray-400 mt-0.5">Not case-sensitive. Lookalike letters (𝓯𝓻𝓮𝓮, ｆｒｅｅ) count as plain ones, and extra spaces or line breaks are ignored.</p>
        )}
    </div>
  )
}

export default function RuleEditor({ initial, stats, scope, onSave, onCancel, onDryRun }: {
  initial: RuleDraft
  // The saved rule's counts of live posts checked and matched; none for a new rule.
  stats?: RuleStats
  // Which posts timeline scan checks now: a dry run on another scope no longer counts.
  scope: ScanScope
  onSave: (rule: RuleDraft) => Promise<void>
  onCancel: () => void
  // Checks conditions against recent public posts; absent while there's no account to read them as.
  onDryRun?: (groups: RuleCondition[][]) => Promise<DryRunResult>
}) {
  // The last dry run on recent posts, for the conditions and scope it checked.
  // The server keeps the same result for DRY_RUN_SAMPLE_MS, and counts it when
  // those conditions are saved on that scope.
  const [sample, setSample] = useState<{ key: string; scope: ScanScope; at: number; stats: DryRunResult } | null>(null)
  const [expired, setExpired] = useState(false)
  useEffect(() => {
    if (!sample) return
    setExpired(false)
    const t = setTimeout(() => setExpired(true), Math.max(0, sample.at + DRY_RUN_SAMPLE_MS - Date.now()))
    return () => clearTimeout(t)
  }, [sample])
  // The conditions a moderator accepted as broad but spam; editing them takes it back.
  const [acceptedKey, setAcceptedKey] = useState<string | null>(null)
  const [dryRunning, setDryRunning] = useState(false)
  const [dryRunError, setDryRunError] = useState<string | null>(null)
  // The rule as opened is the baseline: polling replaces `initial`, but only
  // its fresher counts are used, and only while nobody else has saved it.
  const [opened] = useState(initial)
  const [rule, setRule] = useState<RuleDraft>(initial)
  const changedElsewhere = opened.updated_at !== undefined && initial.updated_at !== opened.updated_at
  const saved = stats ? { ...opened, ...(changedElsewhere ? NO_COUNTS : stats) } : null
  const key = conditionsKey(rule.groups)
  const staleBecause = !sample ? null
    : sample.key !== key ? 'The conditions changed since the last dry run.'
      : sample.scope !== scope ? 'Which posts timeline scan checks changed since the last dry run.'
        : expired ? 'The last dry run is over an hour old.' : null
  const currentSample = sample && !staleBecause ? sample.stats : null
  const dryRunBlocker = currentSample ? reportBlocker(currentSample) : null
  const unaccepted = resolveRuleMode(saved, rule, currentSample)
  // Also when new conditions would put a reporting rule back to review only for being broad.
  const canAcceptBroad = unaccepted.broad && (unaccepted.blocker ?? unaccepted.heldBack) !== null
  const acceptBroad = canAcceptBroad && acceptedKey === key
  const decision = acceptBroad ? resolveRuleMode(saved, rule, currentSample, true) : unaccepted
  const { blocker } = decision
  const backToReview = rule.mode === 'report' && decision.mode === 'review'

  const dryRun = async () => {
    if (!onDryRun) return
    setDryRunning(true)
    setDryRunError(null)
    try {
      const stats = await onDryRun(rule.groups)
      setSample({ key, scope, at: Date.now(), stats })
    } catch (err) {
      setDryRunError(err instanceof Error ? err.message : 'The dry run failed')
    } finally {
      setDryRunning(false)
    }
  }
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameId = useId()
  const modeId = useId()
  const commentId = useId()
  // An edit or fresh counts can take away the counts behind a rule not yet
  // reporting; take it off report too, so the select never sits on a disabled option.
  useEffect(() => {
    if (rule.mode === 'report' && blocker) setRule((r) => ({ ...r, mode: 'review' }))
  }, [rule.mode, blocker])
  const set = (patch: Partial<RuleDraft>) => setRule((r) => ({ ...r, ...patch }))
  const setGroup = (gi: number, group: RuleCondition[]) =>
    set({ groups: group.length === 0 ? rule.groups.filter((_, i) => i !== gi) : rule.groups.map((g, i) => (i === gi ? group : g)) })

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await onSave(acceptBroad ? { ...rule, accept_broad: true } : rule)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the rule')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="border border-indigo-200 bg-indigo-50/50 rounded-lg p-4 space-y-3">
      <div>
        <label htmlFor={nameId} className={LABEL}>Rule name</label>
        <input id={nameId} type="text" value={rule.name} maxLength={RULE_LIMITS.name} onChange={(e) => set({ name: e.target.value })}
          placeholder="e.g. Mastodon account phishing" className={INPUT} />
      </div>

      <div>
        <p className={LABEL}>Conditions</p>
        <p className="text-xs text-gray-400 mb-1.5">A post matches when every condition in any one group is true.</p>
        {rule.groups.map((group, gi) => (
          <div key={gi}>
            {gi > 0 && <p className="text-xs font-medium text-gray-400 uppercase tracking-wide my-1.5 pl-1">or</p>}
            <div className="border border-gray-200 rounded bg-white p-2.5 space-y-1.5">
              {group.map((c, ci) => (
                <ConditionRow key={ci} condition={c}
                  onChange={(next) => setGroup(gi, group.map((c2, i) => (i === ci ? next : c2)))}
                  onRemove={() => setGroup(gi, group.filter((_, i) => i !== ci))} />
              ))}
              {group.length < RULE_LIMITS.conditionsPerGroup && (
                <button type="button" onClick={() => setGroup(gi, [...group, defaultCondition()])}
                  className="px-2 py-1 text-xs border border-gray-200 rounded hover:bg-gray-50">
                  + AND condition
                </button>
              )}
            </div>
          </div>
        ))}
        {rule.groups.length < RULE_LIMITS.groups && (
          <button type="button" onClick={() => set({ groups: [...rule.groups, [defaultCondition()]] })}
            className="mt-1.5 px-2 py-1 text-xs border border-gray-200 rounded bg-white hover:bg-gray-50">
            + OR group
          </button>
        )}
      </div>

      <div className="bg-white border-2 border-indigo-200 rounded-lg p-3 space-y-2">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-gray-800">Try these conditions first</p>
            <p className="text-xs text-gray-500 mt-0.5">
              {onDryRun
                ? <>Checks them against the latest {BROAD_RULE_MIN_CHECKED} public posts before you save. Nothing is stored or reported.
                  A rule matching {BROAD_RULE_SHARE * 100}% or less can be set to report now, without waiting for live posts.</>
                : 'Choose the account timeline scan runs as, at the top of the page, to try a rule on recent posts.'}
            </p>
          </div>
          <button type="button" onClick={dryRun} disabled={!onDryRun || dryRunning}
            className="shrink-0 px-3 py-1.5 text-sm font-medium bg-indigo-600 text-white rounded hover:bg-indigo-700 disabled:opacity-50">
            {dryRunning ? 'Checking…' : '▶ Dry run on recent posts'}
          </button>
        </div>
        {currentSample && (
          <p className={`text-sm rounded px-2.5 py-1.5 ${dryRunBlocker ? 'bg-amber-50 text-amber-800' : 'bg-green-50 text-green-800'}`}>
            {currentSample.posts_checked === 0
              ? 'No recent public posts to check.'
              : `Matched ${currentSample.posts_matched} of ${currentSample.posts_checked} recent public posts (${sharePercent(currentSample)}).`}
            {' '}{!dryRunBlocker ? 'Narrow enough to report.'
              : currentSample.posts_checked < BROAD_RULE_MIN_CHECKED
                ? `That's all the recent public posts that could be read, short of the ${BROAD_RULE_MIN_CHECKED} needed. Save it as review only and live posts make up the rest.`
                : 'Over the limit: narrow it, or check the matches below and accept them if they\'re spam.'}
          </p>
        )}
        {currentSample && currentSample.examples.length > 0 && (
          <details open={dryRunBlocker !== null} className="text-xs">
            <summary className="cursor-pointer select-none text-gray-600">
              {currentSample.examples.length < currentSample.posts_matched
                ? `The first ${currentSample.examples.length} matches` : 'The matches'}
            </summary>
            <ul className="mt-1.5 space-y-1.5">
              {currentSample.examples.map((ex, i) => {
                const href = safeHref(ex.url)
                return (
                <li key={i} className="border border-gray-100 rounded px-2 py-1.5">
                  <span className="font-mono text-gray-500">{ex.acct ? `@${ex.acct}` : 'unknown account'}</span>
                  {href && <a href={href} target="_blank" rel="noreferrer" className="ml-2 text-indigo-600 hover:underline">open</a>}
                  <p className="text-gray-700 break-words mt-0.5">{ex.text || '(no text)'}</p>
                </li>
                )
              })}
            </ul>
          </details>
        )}
        {staleBecause && <p className="text-xs text-gray-500">{staleBecause} Run it again.</p>}
        {dryRunError && <p role="alert" className="text-xs text-red-600">{dryRunError}</p>}
      </div>

      <div>
        <label htmlFor={modeId} className={LABEL}>When a post matches</label>
        <select id={modeId} value={rule.mode} onChange={(e) => set({ mode: e.target.value as RuleMode })} className={INPUT}>
          <option value="review">Review only: matches wait under Review</option>
          <option value="report" disabled={blocker !== null}>Report automatically{blocker ? ' (once it has checked enough posts)' : ''}</option>
        </select>
        {rule.mode === 'review' && <p className="text-xs text-gray-400 mt-1">A moderator reports or dismisses each match. Nothing is sent to Mastodon on its own.</p>}
        {blocker && <p className="text-xs text-amber-700 mt-1">Reporting automatically unlocks once the rule is shown to be narrow. {blocker}</p>}
        {canAcceptBroad && (
          <label className="flex items-start gap-2 mt-1.5 text-xs text-gray-700">
            <input type="checkbox" className="mt-0.5" checked={acceptBroad} onChange={(e) => setAcceptedKey(e.target.checked ? key : null)} />
            <span>
              I've checked its matches and they're spam, so let it report anyway. A spam wave can make a good rule match more
              than {BROAD_RULE_SHARE * 100}% of posts. The hourly report limit still applies.
            </span>
          </label>
        )}
        {backToReview && (
          <p className="text-xs text-amber-700 mt-1">
            New conditions start its counts again, so saving puts this rule back to review only. {decision.heldBack}
          </p>
        )}
      </div>

      {rule.mode === 'report' && (
        <>
          <div>
            <label htmlFor={commentId} className={LABEL}>Report comment</label>
            <input id={commentId} type="text" value={rule.report_comment} maxLength={RULE_LIMITS.reportComment}
              onChange={(e) => set({ report_comment: e.target.value })} placeholder="e.g. auto-report: mastodon-account-phishing" className={INPUT} />
            <p className="text-xs text-gray-400 mt-1">Moderators see this on the report. Up to {RULE_LIMITS.reportComment} characters.</p>
          </div>
          <label className="flex items-center gap-2 text-xs text-gray-600">
            <input type="checkbox" checked={rule.forward} onChange={(e) => set({ forward: e.target.checked })} />
            Forward the report to the poster's server
          </label>
        </>
      )}

      {changedElsewhere && (
        <p className="text-xs text-amber-700">Someone else saved this rule since you opened it. Cancel and open it again to see their changes.</p>
      )}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={save} disabled={saving}
          className="px-4 py-1.5 bg-indigo-600 text-white text-sm rounded hover:bg-indigo-700 disabled:opacity-50">
          {saving ? 'Saving…' : 'Save rule'}
        </button>
        <button type="button" onClick={onCancel} disabled={saving}
          className="px-4 py-1.5 border border-gray-200 text-sm rounded hover:bg-gray-50 disabled:opacity-50">
          Cancel
        </button>
      </div>
    </div>
  )
}
