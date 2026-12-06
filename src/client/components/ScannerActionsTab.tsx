import { Fragment, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../lib/api.ts'
import { countryFlag } from '../../shared/countryFlag.ts'
import { formatDateTime } from '../lib/formatDate.ts'
import { ActionBadge, AccountStatusBadges, ScoreBadge, SourceBadge } from './scanner/Badges.tsx'
import { DnsDetailsPanel } from './scanner/DnsDetailsPanel.tsx'
import { IpReputationPanel, EmailReputationPanel } from './scanner/VendorReputationPanel.tsx'
import { fetchAccountIps } from './scanner/fetchAccountIps.ts'
import { CopyResultsButton } from './CopyResultsButton.tsx'
import { accountStatusLabels, formatScanResultMarkdown } from '../lib/scanResultMarkdown.ts'
import { SCANNER_ACTION_TRIGGER_LABEL, type ScannerActionEntry } from '../../shared/scanner-action-types.ts'

const PAGE_SIZE = 50

export default function ScannerActionsTab({ instanceHost }: { instanceHost?: string }) {
  const [entries, setEntries] = useState<ScannerActionEntry[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set())

  function toggleExpanded(id: number) {
    setExpandedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  useEffect(() => {
    setLoading(true)
    setError(null)
    apiFetch(`/api/scanner/actions?limit=${PAGE_SIZE}&offset=${offset}`)
      .then(r => r.ok ? r.json() : Promise.reject(r.statusText))
      .then(d => { setEntries(d.entries); setTotal(d.total) })
      .catch(e => setError(String(e)))
      .finally(() => setLoading(false))
  }, [offset])

  const totalPages = Math.ceil(total / PAGE_SIZE)
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1

  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 mb-1">
        <div className="flex items-baseline gap-2">
          <h2 className="text-xl font-bold text-gray-900">Action Log</h2>
          {total > 0 && <span className="text-xs text-gray-400">{total.toLocaleString()} actions</span>}
        </div>
        {instanceHost && (
          <Link
            to={`/${instanceHost}/scanner_actions/notifications`}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border border-gray-200 text-gray-600 hover:bg-gray-50 hover:text-gray-900 transition-colors shrink-0"
          >
            <span>🔔</span>
            <span>Notifications</span>
          </Link>
        )}
      </div>
      <p className="text-sm text-gray-500 mb-4">Actions taken on accounts in this instance — both by the scanner and manual moderator actions detected at scan time.</p>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">{error}</div>
      )}

      {loading ? (
        <div className="text-center py-16 text-gray-400 text-sm">Loading…</div>
      ) : entries.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl p-8 space-y-5">
          <div className="text-center space-y-1">
            <p className="text-2xl">📋</p>
            <h3 className="font-semibold text-gray-800">No actions recorded yet</h3>
            <p className="text-sm text-gray-500">Actions taken on accounts will appear here as they happen.</p>
          </div>
          <div className="border-t border-gray-100 pt-5 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">What gets logged</p>
            <ul className="space-y-2 text-sm text-gray-600">
              <li className="flex gap-2.5">
                <span className="mt-0.5 text-gray-400 shrink-0">•</span>
                <span>Automatic actions taken by the scanner when an account's score exceeds a configured threshold.</span>
              </li>
              <li className="flex gap-2.5">
                <span className="mt-0.5 text-gray-400 shrink-0">•</span>
                <span>Manual actions taken via the Review Log — silence, freeze, suspend, approve, or reject.</span>
              </li>
              <li className="flex gap-2.5">
                <span className="mt-0.5 text-gray-400 shrink-0">•</span>
                <span>Manual moderator actions detected at scan time — accounts already silenced or frozen in Mastodon before the scanner ran.</span>
              </li>
            </ul>
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50 text-xs text-gray-500 font-medium">
                <th className="px-4 py-2.5 text-left">When</th>
                <th className="px-4 py-2.5 text-left">Username</th>
                <th className="px-4 py-2.5 text-left">Action</th>
                <th className="px-4 py-2.5 text-left hidden sm:table-cell">Source</th>
                <th className="px-4 py-2.5 text-left">Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {entries.map(entry => {
                const hasDetails = (entry.scan_reasons && entry.scan_reasons.length > 0)
                  || entry.scan_ip_country
                  || (entry.raw_score !== null && entry.raw_score !== entry.score)
                  || entry.action_thresholds !== null
                  || entry.dns_data !== null
                  || entry.ip_reputation_data !== null
                  || entry.email_reputation_data !== null
                  || entry.before_state !== null
                const expanded = expandedIds.has(entry.id)
                return (
                  <Fragment key={entry.id}>
                    <tr
                      className={`transition-colors ${hasDetails ? 'cursor-pointer hover:bg-gray-50' : ''}`}
                      onClick={() => hasDetails && toggleExpanded(entry.id)}
                    >
                      <td className="px-4 py-2.5 text-gray-500 whitespace-nowrap text-xs">
                        {formatDateTime(new Date(entry.actioned_at * 1000))}
                      </td>
                      <td className="px-4 py-2.5">
                        {entry.username ? (
                          <Link
                            to={`/${new URL(entry.instance_url).hostname}/accounts/${entry.account_id}`}
                            className="text-indigo-600 hover:text-indigo-800 font-mono text-xs"
                            onClick={e => e.stopPropagation()}
                          >
                            @{entry.username}
                          </Link>
                        ) : (
                          <span className="text-gray-400 font-mono text-xs">{entry.account_id}</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <ActionBadge action={entry.action} />
                      </td>
                      <td className="px-4 py-2.5 hidden sm:table-cell">
                        <SourceBadge source={entry.source} trigger={entry.trigger} actorUsername={entry.actor_username} />
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          {entry.score !== null ? <ScoreBadge score={entry.score} /> : <span className="text-gray-300">—</span>}
                          {hasDetails && (
                            <span className="text-gray-400 text-xs select-none">{expanded ? '▾' : '▸'}</span>
                          )}
                        </div>
                      </td>
                    </tr>
                    {hasDetails && expanded && (
                      <tr key={`${entry.id}-details`} className="bg-gray-50">
                        <td colSpan={5} className="px-4 pb-3 pt-1">
                          <div className="flex flex-col gap-2">
                            <div className="flex justify-end">
                              <CopyResultsButton
                                getText={() => formatScanResultMarkdown({
                                  username: entry.username,
                                  accountId: entry.account_id,
                                  score: entry.score,
                                  rawScore: entry.raw_score,
                                  reasons: entry.scan_reasons,
                                  ipCountry: entry.scan_ip_country,
                                  action: entry.action,
                                  timestamp: entry.actioned_at,
                                  ipReputation: entry.ip_reputation_data,
                                  emailReputation: entry.email_reputation_data,
                                  dns: entry.dns_data,
                                  extraNotes: [
                                    `Source: ${entry.source === 'scanner'
                                      ? (entry.trigger ? `scanner (${SCANNER_ACTION_TRIGGER_LABEL[entry.trigger]})` : 'scanner')
                                      : (entry.actor_username ? `@${entry.actor_username}` : 'admin')}`,
                                    ...(entry.before_state && accountStatusLabels(entry.before_state).length > 0
                                      ? [`Before action: ${accountStatusLabels(entry.before_state).join(', ')}`]
                                      : []),
                                  ],
                                })}
                              />
                            </div>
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
                                {entry.action_thresholds.reject != null && (
                                  <span className="text-xs text-gray-500"><span className="text-gray-400">reject threshold</span> {entry.action_thresholds.reject}</span>
                                )}
                                {entry.action_thresholds.approve != null && (
                                  <span className="text-xs text-gray-500"><span className="text-gray-400">approve threshold</span> {entry.action_thresholds.approve}</span>
                                )}
                              </div>
                            )}
                            {entry.scan_reasons && entry.scan_reasons.length > 0 && (
                              <ul className="flex flex-col gap-0.5">
                                {entry.scan_reasons.map((reason, i) => (
                                  <li key={i} className="text-xs text-gray-500">{reason}</li>
                                ))}
                              </ul>
                            )}
                            <IpReputationPanel reputation={entry.ip_reputation_data} fetchAccountIps={() => fetchAccountIps(entry.account_id)} compact />
                            <EmailReputationPanel reputation={entry.email_reputation_data} compact />
                            {entry.dns_data && (
                              <DnsDetailsPanel dns={entry.dns_data} compact />
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
          </div>

          {totalPages > 1 && (
            <div className="border-t border-gray-100 px-4 py-3 flex items-center justify-between">
              <span className="text-xs text-gray-400">Page {currentPage} of {totalPages}</span>
              <div className="flex gap-2">
                {offset > 0 && (
                  <button onClick={() => setOffset(0)} className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50">« First</button>
                )}
                <button
                  onClick={() => setOffset(o => Math.max(0, o - PAGE_SIZE))}
                  disabled={offset === 0}
                  className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Previous
                </button>
                <button
                  onClick={() => setOffset(o => o + PAGE_SIZE)}
                  disabled={offset + PAGE_SIZE >= total}
                  className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
