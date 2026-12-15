import {
  BROAD_RULE_MIN_CHECKED, BROAD_RULE_SHARE, SCAN_SCOPES, SCAN_SCOPE_LABEL,
  isBroadRule, sharePercent, type RuleCondition, type ScanScope, type TimelineScanRule,
} from '../../../shared/timeline-scan-rules.ts'
import { TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE } from '../../../shared/timeline-scan-retention.ts'
import RuleEditor, { emptyRule, type DryRunResult, type RuleDraft } from './RuleEditor.tsx'
import { BADGE, describeGroups } from './PostList.tsx'
import { Toggle } from './controls.tsx'
import { SECONDARY_BUTTON, type Rule } from './types.ts'

function RuleRow({ rule, busy, editingAny, onToggle, onEdit, onRemove }: {
  rule: Rule
  busy: boolean
  editingAny: boolean
  onToggle: () => void
  onEdit: () => void
  onRemove: () => void
}) {
  return (
    <div className="border border-gray-200 rounded-lg p-3 flex items-start gap-3">
      <span className="mt-0.5"><Toggle on={rule.enabled} label={`Rule ${rule.name} on`} disabled={busy} onClick={onToggle} /></span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium text-gray-800">{rule.name}</span>
          {rule.mode === 'report'
            ? <span className={`${BADGE} bg-indigo-50 text-indigo-600`}>Reports</span>
            : <span className={`${BADGE} bg-amber-50 text-amber-700`}>Review only</span>}
          {rule.mode === 'report' && rule.forward && <span className={`${BADGE} bg-gray-100 text-gray-600`}>forwarded</span>}
          {!rule.enabled && <span className="text-xs text-gray-400">disabled</span>}
        </div>
        <p className="text-sm text-gray-600 break-words mt-1">{describeGroups(rule.groups)}</p>
        {rule.mode === 'report' && <p className="text-xs text-gray-400 mt-1 break-words">Report comment: {rule.report_comment}</p>}
        {rule.posts_checked > 0 && (
          <p className="text-xs text-gray-400 mt-1">
            Matched {rule.posts_matched.toLocaleString()} of {rule.posts_checked.toLocaleString()} posts checked ({sharePercent(rule)})
          </p>
        )}
        {rule.mode === 'review' && rule.posts_checked < BROAD_RULE_MIN_CHECKED && (
          <p className="text-xs text-gray-400 mt-1">
            Before this rule can report automatically, it needs {BROAD_RULE_MIN_CHECKED} posts checked
            ({rule.posts_checked.toLocaleString()} so far), to make sure it isn't too broad. Leave it on and wait for live posts,
            or open Edit and use “Dry run on recent posts” to check the latest {BROAD_RULE_MIN_CHECKED} now.
          </p>
        )}
        {isBroadRule(rule) && (
          <div className="mt-1.5 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800">
            This rule matches {sharePercent(rule)} of posts, more than the {BROAD_RULE_SHARE * 100}% a spam rule usually does.
            Only the latest {TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE.toLocaleString()} matched posts are kept,
            so a broad rule pushes out the others.
            Add conditions to narrow it.
          </div>
        )}
      </div>
      <div className="flex flex-col gap-1 items-end shrink-0">
        <button type="button" onClick={onEdit} disabled={editingAny}
          className="px-2 py-0.5 text-xs border border-gray-200 rounded hover:bg-gray-50 disabled:opacity-50">
          Edit
        </button>
        <button type="button" onClick={onRemove} disabled={busy}
          className="px-2 py-0.5 text-xs text-red-600 hover:bg-red-50 rounded disabled:opacity-50">
          Delete
        </button>
      </div>
    </div>
  )
}

// The scan scope, the rules with their editor, and the rules notice.
export default function RulesCard({ scope, rules, editing, busy, rulesNotice, onScopeChange, onDismissNotice, onEdit, onSave, onToggle, onRemove, onDryRun }: {
  scope: ScanScope
  rules: Rule[]
  editing: string | 'new' | null
  busy: boolean
  rulesNotice: string | null
  onScopeChange: (scope: ScanScope) => void
  onDismissNotice: () => void
  onEdit: (id: string | 'new' | null) => void
  onSave: (id: string | 'new', draft: RuleDraft) => Promise<void>
  onToggle: (rule: Rule) => void
  onRemove: (rule: TimelineScanRule) => void
  onDryRun?: (groups: RuleCondition[][]) => Promise<DryRunResult>
}) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <label htmlFor="timeline-scan-scope" className="text-xs font-medium text-gray-600">Scan posts from</label>
        <select id="timeline-scan-scope" value={scope} disabled={busy} onChange={(e) => onScopeChange(e.target.value as ScanScope)}
          className="px-2 py-1 text-xs border border-gray-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400 disabled:opacity-50">
          {SCAN_SCOPES.map((s) => <option key={s} value={s}>{SCAN_SCOPE_LABEL[s]}</option>)}
        </select>
        {scope !== 'remote' && (
          <span className="text-xs text-gray-400">Reports on your own accounts go to your moderators, like any user report.</span>
        )}
      </div>

      {rulesNotice && (
        <div role="status" className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800 flex items-start gap-2">
          <span className="flex-1">{rulesNotice}</span>
          <button type="button" onClick={onDismissNotice} aria-label="Dismiss" className="text-amber-700 hover:text-amber-900">×</button>
        </div>
      )}
      {rules.length === 0 && editing !== 'new' ? (
        <p className="text-sm text-gray-500">No rules yet. New rules start as review only: their matches wait under Review, and nothing is reported.</p>
      ) : (
        <div className="space-y-2">
          {rules.map((rule) => editing === rule.id ? (
            <RuleEditor key={rule.id} initial={rule} stats={rule} scope={scope}
              onSave={(d) => onSave(rule.id, d)} onCancel={() => onEdit(null)} onDryRun={onDryRun} />
          ) : (
            <RuleRow key={rule.id} rule={rule} busy={busy} editingAny={editing !== null}
              onToggle={() => onToggle(rule)} onEdit={() => onEdit(rule.id)} onRemove={() => onRemove(rule)} />
          ))}
        </div>
      )}

      {editing === 'new' ? (
        <RuleEditor initial={emptyRule()} scope={scope} onSave={(d) => onSave('new', d)} onCancel={() => onEdit(null)}
          onDryRun={onDryRun} />
      ) : editing === null && (
        <button type="button" onClick={() => onEdit('new')} className={SECONDARY_BUTTON}>+ Add rule</button>
      )}
    </div>
  )
}
