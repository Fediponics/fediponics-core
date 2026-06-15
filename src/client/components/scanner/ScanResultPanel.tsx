import { useState } from 'react'
import type { ScanRunResult, ScanEntry } from './types.ts'
import { ScoreBadge, ActionBadge, AccountStatusBadges, ReasonsPanel } from './Badges.tsx'
import { DnsDetailsPanel } from './DnsDetailsPanel.tsx'
import { apiFetch } from '../../lib/api.ts'
import { countryFlag } from '../../lib/countryFlag.ts'

function AccountDetailsPanel({ entry, demoMode }: { entry: ScanEntry; demoMode: boolean }) {
  const joined = entry.created_at ? new Date(entry.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : null
  const lastPost = entry.last_status_at ? new Date(entry.last_status_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : null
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
        <div className="text-xs space-y-0.5">
          <span className="text-gray-500 font-medium">Profile fields:</span>
          {entry.profile_fields.map((f, i) => (
            <div key={i} className="flex gap-2 pl-2">
              <span className="text-gray-500">{f.name}:</span>
              <span className="text-gray-700" dangerouslySetInnerHTML={{ __html: f.value }} />
              {f.verified_at && <span className="text-green-600">✓</span>}
            </div>
          ))}
        </div>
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
                className="text-xs px-3 py-1.5 rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 transition-colors flex-shrink-0"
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
}: {
  lastResult: ScanRunResult
  instanceUrl: string
  appRole: 'owner' | 'admin' | 'user'
  onDismiss: () => void
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const isDry = lastResult.dry_run
  const demoMode = (() => { try { return localStorage.getItem('demoMode') === '1' } catch { return false } })()
  const actioned = lastResult.preview.filter((e) => e.predicted_action !== 'none')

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

      {lastResult.preview.length === 0 ? (
        <div className={`text-center py-8 text-sm ${isDry ? 'text-amber-600' : 'text-gray-400'}`}>
          No eligible accounts found.
        </div>
      ) : (
        <div className={`divide-y ${isDry ? 'divide-amber-100' : 'divide-gray-100'}`}>
          {lastResult.preview.map((entry) => (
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
                <div className="w-28 flex-shrink-0 flex flex-col items-start gap-0.5">
                  <span className="text-[10px] text-gray-400 uppercase tracking-wide leading-none">Proposed Action</span>
                  <ActionBadge action={entry.predicted_action} dry={isDry} />
                </div>
                <div className="w-40 flex-shrink-0 flex flex-col items-start gap-0.5">
                  <span className="text-[10px] text-gray-400 uppercase tracking-wide leading-none">Current Status</span>
                  <AccountStatusBadges status={entry.account_status} />
                </div>
                <span className="text-gray-400 text-xs">
                  {expandedId === entry.account_id ? '▲' : '▼'}
                </span>
              </div>
              {expandedId === entry.account_id && (
                <>
                  <ReasonsPanel reasons={entry.reasons} rawScore={isDry ? entry.raw_score : undefined} />
                  <DnsDetailsPanel dns={entry.dns} />
                  {isDry && (appRole === 'owner' || appRole === 'admin') && (
                    <FeedbackPanel entry={entry} demoMode={demoMode} />
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
