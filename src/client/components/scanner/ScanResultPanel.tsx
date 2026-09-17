import { useState, useMemo, useEffect } from 'react'
import type { ScanRunResult, ScanEntry, AccountStatus } from './types.ts'
import { ScoreBadge, ActionBadge, AccountStatusBadges, ReasonsPanel } from './Badges.tsx'
import { DnsDetailsPanel } from './DnsDetailsPanel.tsx'
import { IpReputationPanel, EmailReputationPanel } from './VendorReputationPanel.tsx'
import { apiFetch, parseApiError, friendlyApiError, wasElevationHandled } from '../../lib/api.ts'
import { countryFlag } from '../../lib/countryFlag.ts'
import { sanitizeHtml } from '../../lib/sanitize.ts'
import { formatDate } from '../../lib/formatDate.ts'
import { CopyResultsButton } from '../CopyResultsButton.tsx'
import { formatScanResultMarkdown } from '../../lib/scanResultMarkdown.ts'

type ManualAction = 'silence' | 'disable' | 'suspend'
type ReverseAction = 'unsuspend' | 'unsilence'

function nextStatus(status: AccountStatus, action: ManualAction | ReverseAction | 'approve'): AccountStatus {
  switch (action) {
    case 'silence': return { ...status, silenced: true }
    case 'unsilence': return { ...status, silenced: false }
    case 'disable': return { ...status, disabled: true }
    case 'suspend': return { ...status, suspended: true }
    case 'unsuspend': return { ...status, suspended: false }
    case 'approve': return { ...status, approved: true, confirmed: true }
  }
}

// Manual moderation actions offered below a dry-run entry's reasons, mirroring
// Review Log's per-row buttons — lets an admin act on what the scan found
// without leaving the preview. Not shown for completed (non-dry) runs, where
// the action already happened.
function TakeActionPanel({
  entry,
  status,
  onStatusChange,
  onRejected,
}: {
  entry: ScanEntry
  status: AccountStatus
  onStatusChange: (accountId: string, status: AccountStatus) => void
  onRejected: (accountId: string) => void
}) {
  const [busy, setBusy] = useState(false)

  const performAction = async (type: ManualAction) => {
    if (!confirm(`Perform action "${type}" on @${entry.username ?? entry.account_id}?`)) return
    setBusy(true)
    try {
      const res = await apiFetch(`/api/admin/accounts/${entry.account_id}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, username: entry.username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      onStatusChange(entry.account_id, nextStatus(status, type))
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Action failed'))
    } finally {
      setBusy(false)
    }
  }

  const reverseAction = async (action: ReverseAction) => {
    const label = action === 'unsuspend' ? 'Unsuspend' : 'Unsilence'
    if (!confirm(`${label} @${entry.username ?? entry.account_id}?`)) return
    setBusy(true)
    try {
      const res = await apiFetch(`/api/admin/accounts/${entry.account_id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: entry.username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      onStatusChange(entry.account_id, nextStatus(status, action))
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : `${label} failed`))
    } finally {
      setBusy(false)
    }
  }

  const approve = async () => {
    setBusy(true)
    try {
      const res = await apiFetch(`/api/admin/accounts/${entry.account_id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: entry.username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      onStatusChange(entry.account_id, nextStatus(status, 'approve'))
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Approve failed'))
    } finally {
      setBusy(false)
    }
  }

  const reject = async () => {
    if (!confirm(`Reject signup for @${entry.username ?? entry.account_id}? This will delete the pending account.`)) return
    setBusy(true)
    try {
      const res = await apiFetch(`/api/admin/accounts/${entry.account_id}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: entry.username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      onRejected(entry.account_id)
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Reject failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="border-t border-gray-100 px-4 py-3 bg-gray-50">
      <p className="text-[10px] uppercase tracking-wide text-gray-500 font-semibold mb-1.5">
        Take Action <span className="normal-case text-gray-400 font-normal">— proposed: <ActionBadge action={entry.predicted_action} dry /></span>
      </p>
      <div className="flex items-center gap-1 flex-wrap">
        {!status.approved && (
          <>
            <button onClick={approve} disabled={busy} className="px-2.5 py-1 bg-green-50 text-green-700 text-xs rounded-lg hover:bg-green-100 disabled:opacity-50">
              Approve
            </button>
            <button onClick={reject} disabled={busy} className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200 disabled:opacity-50">
              Reject
            </button>
          </>
        )}
        {status.silenced
          ? <button onClick={() => reverseAction('unsilence')} disabled={busy} className="px-2.5 py-1 bg-orange-500 text-white text-xs font-medium rounded-lg hover:bg-orange-600 disabled:opacity-50">Unsilence</button>
          : <button onClick={() => performAction('silence')} disabled={busy} className="px-2.5 py-1 bg-orange-50 text-orange-700 text-xs rounded-lg hover:bg-orange-100 disabled:opacity-50">Silence</button>
        }
        {status.disabled
          ? <span className="px-2.5 py-1 bg-gray-500 text-white text-xs font-medium rounded-lg" title="Can only be unfrozen on the Mastodon account page">Frozen</span>
          : <button onClick={() => performAction('disable')} disabled={busy} className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200 disabled:opacity-50">Freeze</button>
        }
        {status.suspended
          ? <button onClick={() => reverseAction('unsuspend')} disabled={busy} className="px-2.5 py-1 bg-red-600 text-white text-xs font-medium rounded-lg hover:bg-red-700 disabled:opacity-50">Unsuspend</button>
          : <button onClick={() => performAction('suspend')} disabled={busy} className="px-2.5 py-1 bg-red-50 text-red-700 text-xs rounded-lg hover:bg-red-100 disabled:opacity-50">Suspend</button>
        }
      </div>
    </div>
  )
}

function ProfileFields({ fields }: { fields: ScanEntry['profile_fields'] }) {
  const sanitized = useMemo(
    () => fields.map(f => ({ ...f, sanitizedValue: sanitizeHtml(f.value) })),
    [fields]
  )
  return (
    <div className="text-xs space-y-0.5">
      <span className="text-gray-500 font-medium">Profile fields:</span>
      {sanitized.map((f, i) => (
        <div key={i} className="flex gap-2 pl-2">
          <span className="text-gray-500">{f.name}:</span>
          <span className="text-gray-700" dangerouslySetInnerHTML={{ __html: f.sanitizedValue }} />
          {f.verified_at && <span className="text-green-600">✓</span>}
        </div>
      ))}
    </div>
  )
}

function AccountDetailsPanel({ entry, demoMode }: { entry: ScanEntry; demoMode: boolean }) {
  const joined = entry.created_at ? formatDate(new Date(entry.created_at)) : null
  const lastPost = entry.last_status_at ? formatDate(new Date(entry.last_status_at)) : null
  const hasAvatar = entry.avatar && !entry.avatar.includes('/missing.')
  const hasHeader = entry.header && !entry.header.includes('/missing.')
  const bioText = entry.bio?.replace(/<[^>]+>/g, '').trim()

  return (
    <div className="border-t border-gray-100 px-4 py-3 bg-gray-50 space-y-2">
      <p className="text-xs font-semibold text-gray-600">Account details:</p>
      <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
        {entry.display_name && entry.display_name !== entry.username && (
          <Row label="Display name" value={entry.display_name} />
        )}
        <Row label="Joined" value={joined ?? '—'} />
        <Row label="Domain" value={entry.domain ?? 'local'} />
        <Row label="Bot flag" value={entry.bot ? 'Yes' : 'No'} />
        <Row label="Avatar" value={hasAvatar ? 'Set' : 'Missing'} className={hasAvatar ? '' : 'text-orange-600'} />
        <Row label="Header" value={hasHeader ? 'Set' : 'Missing'} className={hasHeader ? '' : 'text-orange-600'} />
        <Row label="Posts" value={String(entry.statuses_count)} />
        <Row label="Following" value={String(entry.following_count)} />
        <Row label="Followers" value={String(entry.followers_count)} />
        {lastPost && <Row label="Last post" value={lastPost} />}
        {entry.ip && (
          <Row label="Signup IP" value={`${entry.ip}${entry.ip_country_code ? `  ${countryFlag(entry.ip_country_code)} ${entry.ip_country_code}` : ''}`} blur={demoMode} />
        )}
      </div>

      {entry.ips.length > 1 && (
        <div className="text-xs">
          <span className="text-gray-500 font-medium">IP history: </span>
          <span className={demoMode ? 'blur-sm select-none' : ''}>
            {entry.ips.map(i => i.ip).join(', ')}
          </span>
        </div>
      )}

      {bioText && (
        <div className="text-xs">
          <span className="text-gray-500 font-medium">Bio: </span>
          <span className="text-gray-700 italic">{bioText.slice(0, 200)}{bioText.length > 200 ? '…' : ''}</span>
        </div>
      )}

      {entry.profile_fields.length > 0 && (
        <ProfileFields fields={entry.profile_fields} />
      )}

      {entry.invite_request && (
        <div className="text-xs">
          <span className="text-gray-500 font-medium">Invite request: </span>
          <span className="text-gray-700 italic">&quot;{entry.invite_request.slice(0, 300)}{entry.invite_request.length > 300 ? '…' : ''}&quot;</span>
        </div>
      )}
    </div>
  )
}

function Row({ label, value, className, blur }: { label: string; value: string; className?: string; blur?: boolean }) {
  return (
    <>
      <span className="text-gray-500">{label}</span>
      <span className={`text-gray-800 font-mono ${className ?? ''}${blur ? ' blur-sm select-none' : ''}`}>{value}</span>
    </>
  )
}

function FeedbackPanel({ entry, demoMode }: { entry: ScanEntry; demoMode: boolean }) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    setSubmitting(true)
    setError(null)
    try {
      const res = await apiFetch('/api/scanner/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entry, note }),
      })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        setError((j as { error?: string }).error ?? 'Submission failed')
      } else {
        setDone(true)
      }
    } catch {
      setError('Network error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="border-t border-amber-100 bg-amber-50/50">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between px-4 py-2 text-xs text-amber-700 hover:text-amber-900 transition-colors"
      >
        <span className="font-semibold">Send feedback</span>
        <span>{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="px-4 pb-3">
          <AccountDetailsPanel entry={entry} demoMode={demoMode} />
          {done ? (
            <p className="text-xs text-green-700">Feedback submitted — thank you.</p>
          ) : (
            <div className="flex gap-2 items-start">
              <textarea
                value={note}
                onChange={e => setNote(e.target.value)}
                placeholder="Add a note (e.g. this is a real user, should not be flagged)"
                rows={2}
                className="flex-1 text-xs border border-amber-200 rounded-lg px-2.5 py-1.5 resize-none focus:outline-none focus:ring-1 focus:ring-amber-400 bg-white"
              />
              <button
                onClick={submit}
                disabled={submitting}
                className="text-xs px-3 py-1.5 rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 transition-colors shrink-0"
              >
                {submitting ? 'Sending…' : 'Submit'}
              </button>
            </div>
          )}
          {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
        </div>
      )}
    </div>
  )
}

function ServiceErrors({ errors }: { errors: string[] }) {
  const groups = new Map<string, { count: number; suffixes: Set<string> }>()
  for (const err of errors) {
    const spaceIdx = err.lastIndexOf(' ')
    const lastToken = spaceIdx >= 0 ? err.slice(spaceIdx + 1) : err
    const hasDomainSuffix = lastToken.includes('.') && spaceIdx >= 0
    const key = hasDomainSuffix ? err.slice(0, spaceIdx) : err
    const suffix = hasDomainSuffix ? lastToken : null
    if (!groups.has(key)) groups.set(key, { count: 0, suffixes: new Set() })
    const g = groups.get(key)!
    g.count++
    if (suffix) g.suffixes.add(suffix)
  }
  return (
    <>
      {[...groups.entries()].map(([key, { count, suffixes }]) => (
        <div key={key} className="px-4 py-2.5 bg-amber-50 border-b border-amber-100 text-sm text-amber-700">
          <span>{key}</span>
          {suffixes.size === 1 && <span className="ml-1">{[...suffixes][0]}</span>}
          {count > 1 && <span className="ml-1 text-amber-500 font-medium">(×{count})</span>}
          {suffixes.size > 1 && (
            <div className="mt-0.5 text-xs text-amber-600 font-mono">{[...suffixes].join(', ')}</div>
          )}
        </div>
      ))}
    </>
  )
}

export function ScanResultPanel({
  lastResult,
  instanceUrl,
  appRole,
  onDismiss,
  onActionTaken,
  onAccountRejected,
}: {
  lastResult: ScanRunResult
  instanceUrl: string
  appRole: 'owner' | 'admin' | 'user'
  onDismiss: () => void
  // Called after a status-changing action (Approve/Silence/Freeze/Suspend/
  // Unsilence/Unsuspend) succeeds from within this panel, so a host page
  // showing its own copy of this account's status (e.g. AccountDetailTab)
  // can refetch instead of going stale.
  onActionTaken?: (accountId: string) => void
  // Called after Reject succeeds — the account no longer exists, so a host
  // page should navigate away rather than try to refetch it.
  onAccountRejected?: (accountId: string) => void
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  // Local overlay for manual actions taken directly from this panel — entries
  // don't belong to us (lastResult is a prop), so we track status changes and
  // rejections here rather than mutating the parent's data.
  const [statusOverrides, setStatusOverrides] = useState<Map<string, AccountStatus>>(new Map())
  const [rejectedIds, setRejectedIds] = useState<Set<string>>(new Set())

  // A fresh lastResult (a new scan run) makes any prior overlay stale — drop it
  // so this panel doesn't keep showing actions taken against a previous run.
  useEffect(() => {
    setStatusOverrides(new Map())
    setRejectedIds(new Set())
    setExpandedId(null)
  }, [lastResult])

  const isDry = lastResult.dry_run
  const demoMode = (() => { try { return localStorage.getItem('demoMode') === '1' } catch { return false } })()
  const preview = lastResult.preview.filter((e) => !rejectedIds.has(e.account_id))
  // Excludes entries already manually actioned via Take Action — those aren't
  // predictions anymore, so counting them here would make this summary and
  // the row's own "Current Status" badge visibly disagree.
  const actioned = preview.filter((e) => e.predicted_action !== 'none' && !statusOverrides.has(e.account_id))

  return (
    <div className={`border rounded-xl overflow-hidden ${isDry ? 'bg-amber-50 border-amber-200' : 'bg-white border-gray-200'}`}>
      <div className={`flex items-center justify-between px-4 py-3 border-b ${isDry ? 'border-amber-200' : 'border-gray-200'}`}>
        <div>
          <span className={`font-semibold text-sm ${isDry ? 'text-amber-800' : 'text-gray-900'}`}>
            {isDry ? '🧪 Dry Run Preview' : '✓ Scan Complete'}
          </span>
          <span className={`text-xs ml-2 ${isDry ? 'text-amber-600' : 'text-gray-500'}`}>
            {isDry ? 'No changes were made.' : `${lastResult.actioned} account${lastResult.actioned !== 1 ? 's' : ''} actioned.`}
          </span>
        </div>
        <div className={`flex items-center gap-3 text-xs ${isDry ? 'text-amber-700' : 'text-gray-600'}`}>
          <span>{lastResult.checked} accounts checked</span>
          {(lastResult.ipqs_api_calls > 0 || lastResult.ipqs_cache_hits > 0) && (
            <span title="IPQualityScore API calls vs cache hits">
              IPQS calls: {lastResult.ipqs_api_calls} API / {lastResult.ipqs_cache_hits} cached
            </span>
          )}
          {actioned.length > 0 && (
            <span className="font-semibold">
              {actioned.filter((e) => e.predicted_action === 'suspended').length} {isDry ? 'would be ' : ''}suspended,{' '}
              {actioned.filter((e) => e.predicted_action === 'silenced').length} {isDry ? 'would be ' : ''}silenced/limited
            </span>
          )}
          <button onClick={onDismiss} className={`ml-2 ${isDry ? 'text-amber-500 hover:text-amber-800' : 'text-gray-400 hover:text-gray-700'}`}>
            ✕ Dismiss
          </button>
        </div>
      </div>

      {lastResult.ipqs_error && (
        <div className="px-4 py-2.5 bg-red-50 border-b border-red-200 text-sm text-red-700">
          <span className="font-semibold">IPQualityScore error:</span> {lastResult.ipqs_error}
        </div>
      )}
      {lastResult.service_errors && <ServiceErrors errors={lastResult.service_errors} />}
      {lastResult.warnings?.map((warning, i) => (
        <div key={i} className={`px-4 py-2.5 border-b text-sm ${isDry ? 'bg-amber-100/60 border-amber-200 text-amber-800' : 'bg-blue-50 border-blue-100 text-blue-700'}`}>
          {warning}
        </div>
      ))}

      {preview.length === 0 ? (
        <div className={`text-center py-8 text-sm ${isDry ? 'text-amber-600' : 'text-gray-400'}`}>
          No eligible accounts found.
        </div>
      ) : (
        <div className={`divide-y ${isDry ? 'divide-amber-100' : 'divide-gray-100'}`}>
          {preview.map((entry) => {
            const status = statusOverrides.get(entry.account_id) ?? entry.account_status
            return (
            <div key={entry.account_id} className="overflow-hidden">
              <div
                className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer ${isDry ? 'hover:bg-amber-100/50' : 'hover:bg-gray-50'}`}
                onClick={() => setExpandedId(expandedId === entry.account_id ? null : entry.account_id)}
              >
                <ScoreBadge score={entry.score} />
                <div className="flex-1 min-w-0">
                  @{entry.username}
                  <a
                    href={`${instanceUrl}/admin/accounts/${entry.account_id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="font-mono text-lg font-semibold text-indigo-600 hover:text-indigo-800 underline underline-offset-2 transition-colors inline-flex items-center gap-1"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" className="w-[20px] h-[20px] opacity-60" viewBox="0 0 20 20" fill="currentColor">
                      <path d="M11 3a1 1 0 100 2h2.586l-6.293 6.293a1 1 0 101.414 1.414L15 6.414V9a1 1 0 102 0V4a1 1 0 00-1-1h-5z" />
                      <path d="M5 5a2 2 0 00-2 2v8a2 2 0 002 2h8a2 2 0 002-2v-3a1 1 0 10-2 0v3H5V7h3a1 1 0 000-2H5z" />
                    </svg>
                  </a>
                  {entry.email && <span className={`text-xs text-gray-400 ml-2${demoMode ? ' blur-sm select-none' : ''}`}>{entry.email}</span>}
                </div>
                <div className="w-28 shrink-0 flex flex-col items-start gap-0.5">
                  <span className="text-[10px] text-gray-400 uppercase tracking-wide leading-none">Proposed Action</span>
                  <ActionBadge action={entry.predicted_action} dry={isDry} />
                </div>
                <div className="w-40 shrink-0 flex flex-col items-start gap-0.5">
                  <span className="text-[10px] text-gray-400 uppercase tracking-wide leading-none">Current Status</span>
                  <AccountStatusBadges status={status} />
                </div>
                <span className="text-gray-400 text-xs">
                  {expandedId === entry.account_id ? '▲' : '▼'}
                </span>
              </div>
              {expandedId === entry.account_id && (
                <div className="relative">
                  <CopyResultsButton
                    className="absolute top-2 right-3 z-10 p-1 rounded-md text-gray-300 hover:text-gray-600 hover:bg-white transition-colors"
                    getText={() => formatScanResultMarkdown({
                      username: entry.username,
                      accountId: entry.account_id,
                      score: entry.score,
                      rawScore: entry.raw_score,
                      reasons: entry.reasons,
                      ipCountry: entry.ip_country_code,
                      action: entry.predicted_action,
                      dry: isDry,
                      status,
                      ipReputation: entry.ip_reputation,
                      emailReputation: entry.email_reputation,
                      dns: entry.dns,
                    })}
                  />
                  <ReasonsPanel reasons={entry.reasons} rawScore={isDry ? entry.raw_score : undefined} />
                  <IpReputationPanel reputation={entry.ip_reputation} ip={entry.ip} ips={entry.ips.map((e) => e.ip)} />
                  <EmailReputationPanel reputation={entry.email_reputation} />
                  <DnsDetailsPanel dns={entry.dns} />
                  {isDry ? (
                    status ? (
                      <TakeActionPanel
                        entry={entry}
                        status={status}
                        onStatusChange={(id, s) => {
                          setStatusOverrides((prev) => new Map(prev).set(id, s))
                          onActionTaken?.(id)
                        }}
                        onRejected={(id) => {
                          setRejectedIds((prev) => new Set(prev).add(id))
                          onAccountRejected?.(id)
                        }}
                      />
                    ) : (
                      <div className="border-t border-gray-100 px-4 py-3 bg-gray-50 text-xs text-gray-400 italic">
                        Account status unknown — actions unavailable.
                      </div>
                    )
                  ) : (
                    <div className="border-t border-gray-100 px-4 py-3 bg-gray-50">
                      <p className="text-[10px] uppercase tracking-wide text-gray-500 font-semibold mb-1.5">Action Taken</p>
                      <ActionBadge action={entry.predicted_action} dry={false} />
                    </div>
                  )}
                  {isDry && (appRole === 'owner' || appRole === 'admin') && (
                    <FeedbackPanel entry={entry} demoMode={demoMode} />
                  )}
                </div>
              )}
            </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
