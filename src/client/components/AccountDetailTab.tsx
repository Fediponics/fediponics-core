import { Fragment, useCallback, useEffect, useState, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch, parseApiError, friendlyApiError, wasElevationHandled } from '../lib/api.ts'
import { sanitizeHtml, hasRenderableContent } from '../lib/sanitize.ts'
import { countryFlag } from '../lib/countryFlag.ts'
import { formatDate, formatDateTime } from '../lib/formatDate.ts'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'
import type { ScannerActionEntry } from '../../shared/scanner-action-types.ts'
import type { AccountScanResult, ScanRunResult } from './scanner/types.ts'
import { ActionBadge, AccountStatusBadges, ScoreBadge, SourceBadge } from './scanner/Badges.tsx'
import { DnsDetailsPanel } from './scanner/DnsDetailsPanel.tsx'
import { IpReputationPanel, EmailReputationPanel } from './scanner/VendorReputationPanel.tsx'
import { ScanResultPanel } from './scanner/ScanResultPanel.tsx'

interface AdminAccountDetail {
  id: string
  username: string
  domain: string | null
  created_at: string
  email: string
  ip: string | null
  ips: { ip: string; used_at: string }[]
  confirmed: boolean
  suspended: boolean
  silenced: boolean
  disabled: boolean
  approved: boolean
  invite_request: string | null
  role: { id: string; name: string; color: string; highlighted: boolean } | null
  account: {
    display_name: string
    locked: boolean
    bot: boolean
    created_at: string
    note: string
    url: string
    avatar: string
    avatar_static: string
    header: string
    header_static: string
    followers_count: number
    following_count: number
    statuses_count: number
    last_status_at: string | null
    fields: { name: string; value: string; verified_at: string | null }[]
  }
}

function DetailRow({ label, value, blurred }: { label: string; value: string; blurred?: boolean }) {
  return (
    <div className="flex items-center gap-4 px-4 py-2.5">
      <span className="text-xs font-medium text-gray-500 w-32 shrink-0">{label}</span>
      <span className={`text-xs text-gray-900 flex-1 font-mono ${blurred ? 'blur-sm select-none' : ''}`}>{value}</span>
    </div>
  )
}

export default function AccountDetailTab({ accountId, instanceUrl, appRole }: { accountId: string; instanceUrl: string; appRole: 'owner' | 'admin' | 'user' }) {
  const navigate = useNavigate()
  const demoMode = (() => { try { return localStorage.getItem('demoMode') === '1' } catch { return false } })()
  const [account, setAccount] = useState<AdminAccountDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actions, setActions] = useState<ScannerActionEntry[]>([])
  const [scanResult, setScanResult] = useState<AccountScanResult | null>(null)
  const [actionLoading, setActionLoading] = useState(false)
  const [expandedActionIds, setExpandedActionIds] = useState<Set<number>>(new Set())
  const [dryRunResult, setDryRunResult] = useState<ScanRunResult | null>(null)
  const [dryRunScanning, setDryRunScanning] = useState(false)

  function toggleActionExpanded(id: number) {
    setExpandedActionIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const sanitizedNote = useMemo(
    () => sanitizeHtml(account?.account.note ?? ''),
    [account?.account.note]
  )
  const sanitizedFields = useMemo(
    () => account?.account.fields.map(f => ({ ...f, sanitizedValue: sanitizeHtml(f.value) })) ?? [],
    [account?.account.fields]
  )

  const fetchAccount = useCallback(async () => {
    setLoading(true)
    setError('')
    return Promise.all([
      fetch(`/api/admin/accounts/${accountId}`).then(res => {
        if (!res.ok) throw new Error('Failed to load account')
        return res.json()
      }),
      fetch(`/api/scanner/actions?account_id=${encodeURIComponent(accountId)}`).then(res =>
        res.ok ? res.json() : []
      ),
      fetch(`/api/scanner/scan-results/${encodeURIComponent(accountId)}`).then(res =>
        res.ok ? res.json() : null
      ),
    ])
      .then(([acct, acts, scan]) => { setAccount(acct); setActions(acts); setScanResult(scan) })
      .catch(err => setError(err instanceof Error ? err.message : 'Failed to load account'))
      .finally(() => setLoading(false))
  }, [accountId])

  useEffect(() => { fetchAccount() }, [fetchAccount])

  const performAction = async (type: string) => {
    if (!confirm(`Perform action "${type}" on this account?`)) return
    setActionLoading(true)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, username: account?.username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      await fetchAccount()
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Action failed'))
    } finally {
      setActionLoading(false)
    }
  }

  const reverseAction = async (action: 'unsuspend' | 'unsilence') => {
    const label = action === 'unsuspend' ? 'Unsuspend' : 'Unsilence'
    if (!confirm(`${label} this account?`)) return
    setActionLoading(true)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: account?.username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      await fetchAccount()
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : `${label} failed`))
    } finally {
      setActionLoading(false)
    }
  }

  const approve = async () => {
    setActionLoading(true)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: account?.username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      await fetchAccount()
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Approve failed'))
    } finally {
      setActionLoading(false)
    }
  }

  const reject = async () => {
    if (!account) return
    if (!confirm(`Reject signup for @${account.username}? This will delete the pending account.`)) return
    setActionLoading(true)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: account.username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      navigate(`/${new URL(instanceUrl).hostname}/accounts`)
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Reject failed'))
    } finally {
      setActionLoading(false)
    }
  }

  const runDryRun = async () => {
    setDryRunScanning(true)
    try {
      const res = await apiFetch(`/api/scanner/run-account/${encodeURIComponent(accountId)}`, { method: 'POST' })
      if (!res.ok) throw new Error(await parseApiError(res))
      setDryRunResult(await res.json())
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Scan failed'))
    } finally {
      setDryRunScanning(false)
    }
  }

  if (loading) return <div className="text-center py-12 text-gray-400">Loading account...</div>
  if (error) return <ApiErrorMessage error={error} />
  if (!account) return null

  const handle = `@${account.username}${account.domain ? `@${account.domain}` : ''}`
  const hasHeader = account.account.header && !account.account.header.includes('missing')

  return (
    <div>
      {/* Breadcrumb */}
      <div className="flex items-center gap-2 mb-6 text-sm">
        <span className="text-gray-700 font-medium">{handle}</span>
        <a
          href={`${instanceUrl}/admin/accounts/${account.id}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-gray-300 hover:text-indigo-400 transition-colors"
          title="View on server"
        >
          <svg className="w-6 h-6 inline" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
          </svg>
        </a>
      </div>

      {/* Profile card */}
      <div className="rounded-xl overflow-hidden border border-gray-200 mb-6">
        <div
          className="h-32 bg-gray-200"
          style={hasHeader ? { backgroundImage: `url(${account.account.header})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
        />
        <div className="px-5 pb-5 bg-white">
          <div className="flex items-end gap-4 -mt-8 mb-3">
            <img
              src={account.account.avatar}
              alt=""
              className="w-16 h-16 rounded-full border-4 border-white bg-gray-100 shrink-0"
            />
            <div className="flex-1 min-w-0 pb-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg font-bold text-gray-900 leading-tight">
                  {account.account.display_name || account.username}
                </h2>
                {account.account.bot && (
                  <span className="bg-blue-100 text-blue-700 text-xs px-2 py-0.5 rounded-full">Bot</span>
                )}
                {account.account.locked && (
                  <span className="bg-gray-100 text-gray-600 text-xs px-2 py-0.5 rounded-full">🔒 Locked</span>
                )}
                {account.role && (
                  <span className="bg-purple-100 text-purple-700 text-xs px-2 py-0.5 rounded-full">
                    {account.role.name}
                  </span>
                )}
                {account.suspended && <span className="bg-red-100 text-red-700 text-xs px-2 py-0.5 rounded-full">Suspended</span>}
                {account.silenced && <span className="bg-orange-100 text-orange-700 text-xs px-2 py-0.5 rounded-full">Silenced</span>}
                {account.disabled && <span className="bg-gray-100 text-gray-600 text-xs px-2 py-0.5 rounded-full" title="Can only be unfrozen on the Mastodon account page">Disabled/Frozen</span>}
                {!account.approved && <span className="bg-yellow-100 text-yellow-700 text-xs px-2 py-0.5 rounded-full">Pending</span>}
              </div>
              <p className="text-gray-500 text-sm">{handle}</p>
            </div>
            <div className="flex items-center gap-1 shrink-0 pb-1">
              {!account.domain && !account.approved && (
                <>
                  <button
                    onClick={approve}
                    disabled={actionLoading}
                    className="px-2.5 py-1 bg-green-50 text-green-700 text-xs rounded-lg hover:bg-green-100 disabled:opacity-50"
                  >
                    Approve
                  </button>
                  <button
                    onClick={reject}
                    disabled={actionLoading}
                    className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200 disabled:opacity-50"
                  >
                    Reject
                  </button>
                </>
              )}
              {account.silenced
                ? <button onClick={() => reverseAction('unsilence')} disabled={actionLoading} className="px-2.5 py-1 bg-orange-500 text-white text-xs font-medium rounded-lg hover:bg-orange-600 disabled:opacity-50">Unsilence</button>
                : <button onClick={() => performAction('silence')} disabled={actionLoading} className="px-2.5 py-1 bg-orange-50 text-orange-700 text-xs rounded-lg hover:bg-orange-100 disabled:opacity-50">Silence</button>
              }
              {account.disabled
                ? <span className="px-2.5 py-1 bg-gray-500 text-white text-xs font-medium rounded-lg" title="Can only be unfrozen on the Mastodon account page">Disabled/Frozen</span>
                : <button onClick={() => performAction('disable')} disabled={actionLoading} className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200 disabled:opacity-50">Disable/Freeze</button>
              }
              {account.suspended
                ? <button onClick={() => reverseAction('unsuspend')} disabled={actionLoading} className="px-2.5 py-1 bg-red-600 text-white text-xs font-medium rounded-lg hover:bg-red-700 disabled:opacity-50">Unsuspend</button>
                : <button onClick={() => performAction('suspend')} disabled={actionLoading} className="px-2.5 py-1 bg-red-50 text-red-700 text-xs rounded-lg hover:bg-red-100 disabled:opacity-50">Suspend</button>
              }
            </div>
          </div>

          {/* Bio */}
          {sanitizedNote && hasRenderableContent(sanitizedNote) && (
            <div
              className="text-sm text-gray-600 mb-4 [&_a]:text-indigo-600 [&_a]:underline [&_p]:mb-1"
              dangerouslySetInnerHTML={{ __html: sanitizedNote }}
            />
          )}

          {/* Fields */}
          {sanitizedFields.length > 0 && (
            <div className="divide-y divide-gray-100 border border-gray-100 rounded-lg overflow-hidden">
              {sanitizedFields.map((field, i) => (
                <div key={i} className="flex items-start gap-4 px-3 py-2 bg-gray-50">
                  <span className="text-xs font-medium text-gray-500 w-24 shrink-0 pt-0.5">{field.name}</span>
                  <span className={`text-xs flex-1 ${field.verified_at ? 'text-green-700' : 'text-gray-900'}`}>
                    <span dangerouslySetInnerHTML={{ __html: field.sanitizedValue }} />
                    {field.verified_at && <span className="ml-1">✓</span>}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-3 mb-6">
        <div className="bg-gray-50 rounded-xl p-3 text-center border border-gray-100">
          <p className="text-xl font-bold text-gray-900">{account.account.statuses_count.toLocaleString()}</p>
          <p className="text-xs text-gray-500 mt-0.5">Posts</p>
        </div>
        <div className="bg-gray-50 rounded-xl p-3 text-center border border-gray-100">
          <p className="text-xl font-bold text-gray-900">{account.account.followers_count.toLocaleString()}</p>
          <p className="text-xs text-gray-500 mt-0.5">Followers</p>
        </div>
        <div className="bg-gray-50 rounded-xl p-3 text-center border border-gray-100">
          <p className="text-xl font-bold text-gray-900">{account.account.following_count.toLocaleString()}</p>
          <p className="text-xs text-gray-500 mt-0.5">Following</p>
        </div>
      </div>

      {/* Admin details */}
      <div className="mb-6">
        <h3 className="text-sm font-semibold text-gray-700 mb-2">Account Details</h3>
        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden divide-y divide-gray-100">
          <DetailRow label="Email" value={account.email} blurred={demoMode} />
          <DetailRow label="Confirmed" value={account.confirmed ? 'Yes' : 'No'} />
          <DetailRow label="Joined" value={formatDateTime(new Date(account.created_at))} />
          <DetailRow
            label="Last post"
            value={account.account.last_status_at ? formatDate(new Date(account.account.last_status_at)) : 'Never'}
          />
          {account.ip && <DetailRow label="Last IP" value={account.ip} blurred={demoMode} />}
          <DetailRow label="Account ID" value={account.id} />
        </div>
      </div>

      {/* IP history */}
      {account.ips.length > 0 && (
        <div className="mb-6">
          <h3 className="text-sm font-semibold text-gray-700 mb-2">IP History</h3>
          <div className="bg-white border border-gray-200 rounded-xl overflow-hidden divide-y divide-gray-100">
            {account.ips.map((ipEntry, i) => (
              <div key={i} className="flex items-center gap-4 px-4 py-2.5">
                <span className={`text-xs font-mono text-gray-900 flex-1 ${demoMode ? 'blur-sm select-none' : ''}`}>
                  {ipEntry.ip}
                </span>
                <span className="text-xs text-gray-400">{formatDateTime(new Date(ipEntry.used_at))}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Invite request */}
      {account.invite_request && (
        <div className="mb-6">
          <h3 className="text-sm font-semibold text-gray-700 mb-2">Invite Request</h3>
          <div className="bg-yellow-50 border border-yellow-100 rounded-xl p-4 text-sm text-gray-700 whitespace-pre-wrap">
            {account.invite_request}
          </div>
        </div>
      )}

      {/* Bot scanner — on-demand dry run for this account */}
      <div className="mb-6">
        <div className="flex items-center gap-2 mb-2">
          <h3 className="text-sm font-semibold text-gray-700">Bot Scanner Dry Run</h3>
          <button
            onClick={runDryRun}
            disabled={dryRunScanning}
            className="px-4 py-1.5 bg-amber-50 border border-amber-200 text-amber-700 text-sm rounded-lg hover:bg-amber-100 disabled:opacity-50 whitespace-nowrap"
          >
            {dryRunScanning ? '⏳ Running…' : '🧪 Dry Run'}
          </button>
        </div>
        {dryRunResult && (
          <ScanResultPanel
            lastResult={dryRunResult}
            instanceUrl={instanceUrl}
            appRole={appRole}
            onDismiss={() => setDryRunResult(null)}
            onActionTaken={() => fetchAccount()}
            onAccountRejected={() => navigate(`/${new URL(instanceUrl).hostname}/accounts`)}
          />
        )}
      </div>

      {/* Bot scanner reasons — from the latest scan snapshot. Only shown when
          the scanner actually fired rules on this account. */}
      {scanResult && scanResult.reasons.length > 0 && (
        <div className="mb-6">
          <h3 className="text-sm font-semibold text-gray-700 mb-2 flex items-center gap-2">
            Bot Scanner Reasons
            <ScoreBadge score={scanResult.score} />
            <span className="text-xs font-normal text-gray-400">
              scanned {formatDateTime(new Date(scanResult.scanned_at * 1000))}
            </span>
          </h3>
          <div className="bg-white border border-gray-200 rounded-xl p-4">
            <ul className="list-disc ml-5 text-xs text-gray-700 space-y-0.5">
              {scanResult.reasons.map((reason, i) => (
                <li key={i}>{reason}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Scanner actions */}
      <div className="mb-6">
        <h3 className="text-sm font-semibold text-gray-700 mb-2">Action Log</h3>
        {actions.length === 0 ? (
          <div className="bg-white border border-gray-200 rounded-xl px-4 py-6 text-center text-xs text-gray-400">
            No actions recorded for this account yet.
          </div>
        ) : (
          <div className="bg-white border border-gray-200 rounded-xl overflow-hidden divide-y divide-gray-100">
            {actions.map((entry) => {
              const hasDetails = (entry.scan_reasons && entry.scan_reasons.length > 0)
                || entry.scan_ip_country
                || (entry.raw_score !== null && entry.raw_score !== entry.score)
                || entry.action_thresholds !== null
                || entry.dns_data !== null
                || entry.ip_reputation_data !== null
                || entry.email_reputation_data !== null
                || entry.before_state !== null
              const expanded = expandedActionIds.has(entry.id)
              return (
                <Fragment key={entry.id}>
                  <div
                    className={`flex items-center gap-3 px-4 py-2.5 transition-colors ${hasDetails ? 'cursor-pointer hover:bg-gray-50' : ''}`}
                    onClick={() => hasDetails && toggleActionExpanded(entry.id)}
                  >
                    <ActionBadge action={entry.action} />
                    <SourceBadge source={entry.source} trigger={entry.trigger} actorUsername={entry.actor_username} />
                    {entry.score != null && <ScoreBadge score={entry.score} />}
                    <span className="text-xs text-gray-400 ml-auto">
                      {formatDateTime(new Date(entry.actioned_at * 1000))}
                    </span>
                    {hasDetails && (
                      <span className="text-gray-400 text-xs select-none">{expanded ? '▾' : '▸'}</span>
                    )}
                  </div>
                  {hasDetails && expanded && (
                    <div className="bg-gray-50 px-4 pb-3 pt-1">
                      <div className="flex flex-col gap-2">
                        {(entry.scan_ip_country || (entry.raw_score !== null && entry.raw_score !== entry.score)) && (
                          <div className="flex flex-wrap gap-x-4 gap-y-0.5">
                            {entry.scan_ip_country && (
                              <span className="text-xs text-gray-500">
                                <span className="text-gray-400">ip country</span> {countryFlag(entry.scan_ip_country)} {entry.scan_ip_country}
                              </span>
                            )}
                            {entry.raw_score !== null && entry.raw_score !== entry.score && (
                              <span className="text-xs text-gray-500"><span className="text-gray-400">raw score</span> {entry.raw_score}</span>
                            )}
                          </div>
                        )}
                        {entry.before_state && (
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs text-gray-400">before action</span>
                            <AccountStatusBadges status={entry.before_state} hideActive />
                          </div>
                        )}
                        {entry.action_thresholds && (
                          <div className="flex flex-wrap gap-x-4 gap-y-0.5">
                            <span className="text-xs text-gray-500"><span className="text-gray-400">silence threshold</span> {entry.action_thresholds.silence}</span>
                            <span className="text-xs text-gray-500"><span className="text-gray-400">freeze threshold</span> {entry.action_thresholds.freeze}</span>
                            <span className="text-xs text-gray-500"><span className="text-gray-400">suspend threshold</span> {entry.action_thresholds.suspend}</span>
                          </div>
                        )}
                        {entry.scan_reasons && entry.scan_reasons.length > 0 && (
                          <ul className="flex flex-col gap-0.5">
                            {entry.scan_reasons.map((reason, i) => (
                              <li key={i} className="text-xs text-gray-500">{reason}</li>
                            ))}
                          </ul>
                        )}
                        <IpReputationPanel reputation={entry.ip_reputation_data} ip={account.ip} ips={account.ips.map((e) => e.ip)} compact />
                        <EmailReputationPanel reputation={entry.email_reputation_data} compact />
                        {entry.dns_data && (
                          <DnsDetailsPanel dns={entry.dns_data} compact />
                        )}
                      </div>
                    </div>
                  )}
                </Fragment>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
