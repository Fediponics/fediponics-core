import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { apiFetch, parseApiError, friendlyApiError } from '../lib/api.ts'
import { countryFlag } from '../../shared/countryFlag.ts'
import { formatDateTime } from '../lib/formatDate.ts'
import type { AccountScanResult } from './scanner/types.ts'
import { ScoreBadge, AccountStatusBadges } from './scanner/Badges.tsx'
import { DnsDetailsPanel } from './scanner/DnsDetailsPanel.tsx'
import { IpReputationPanel, EmailReputationPanel } from './scanner/VendorReputationPanel.tsx'
import { fetchAccountIps } from './scanner/fetchAccountIps.ts'
import { fetchLiveAccountStatuses, mergeLiveStatus } from './scanner/lastScanLive.ts'
import { CopyResultsButton } from './CopyResultsButton.tsx'
import { formatScanResultMarkdown } from '../lib/scanResultMarkdown.ts'
import { refreshTabBadges } from '../lib/useTabBadges.ts'

type ActionType = 'silence' | 'disable' | 'suspend'
type ReverseAction = 'unsuspend' | 'unsilence'
type SortKey = 'signup' | 'score' | 'username'
type SortDir = 'asc' | 'desc'

const PAGE_SIZE = 20

const DEFAULT_DIR: Record<SortKey, SortDir> = { signup: 'desc', score: 'desc', username: 'asc' }
const SORT_PREF_KEY = 'review-log-sort'

function loadSortPref(): { key: SortKey; dir: SortDir } {
  try {
    const raw = localStorage.getItem(SORT_PREF_KEY)
    if (!raw) return { key: 'signup', dir: DEFAULT_DIR.signup }
    const { key, dir } = JSON.parse(raw) as { key: unknown; dir: unknown }
    const validKey = key === 'signup' || key === 'score' || key === 'username' ? key : 'signup'
    const validDir = dir === 'asc' || dir === 'desc' ? dir : DEFAULT_DIR[validKey]
    return { key: validKey, dir: validDir }
  } catch { return { key: 'signup', dir: DEFAULT_DIR.signup } }
}

function saveSortPref(key: SortKey, dir: SortDir) {
  try { localStorage.setItem(SORT_PREF_KEY, JSON.stringify({ key, dir })) } catch { /* quota exceeded */ }
}

function sortResults(results: AccountScanResult[], key: SortKey, dir: SortDir): AccountScanResult[] {
  const filtered = results.filter((r) => r.predicted_action === 'none')
  return [...filtered].sort((a, b) => {
    if (key === 'score') return dir === 'desc' ? b.score - a.score : a.score - b.score
    if (key === 'username') {
      const cmp = (a.username ?? a.account_id).localeCompare(b.username ?? b.account_id)
      return dir === 'asc' ? cmp : -cmp
    }
    try {
      const aId = BigInt(a.account_id)
      const bId = BigInt(b.account_id)
      const cmp = bId > aId ? 1 : bId < aId ? -1 : 0
      return dir === 'desc' ? cmp : -cmp
    } catch (err) {
      console.warn('ReviewLogTab: non-snowflake account_id', a.account_id, b.account_id, err)
      return 0
    }
  })
}

function HowReviewLogWorks() {
  return (
    <ul className="space-y-2 text-sm text-gray-600">
      <li className="flex gap-2.5">
        <span className="mt-0.5 text-gray-400 shrink-0">1.</span>
        <span>After each scan, accounts the scanner scored but didn't automatically action appear here.</span>
      </li>
      <li className="flex gap-2.5">
        <span className="mt-0.5 text-gray-400 shrink-0">2.</span>
        <span>Expand a row to see why it was flagged, then silence, freeze, suspend, approve, or reject the account manually.</span>
      </li>
      <li className="flex gap-2.5">
        <span className="mt-0.5 text-gray-400 shrink-0">3.</span>
        <span>This list updates automatically when a scan completes.</span>
      </li>
    </ul>
  )
}

interface Props {
  instanceUrl: string
}

export default function ReviewLogTab({ instanceUrl }: Props) {
  const hostname = new URL(instanceUrl).hostname
  const navigate = useNavigate()
  const [refreshKey, setRefreshKey] = useState(0)
  const [ipqsApiCalls, setIpqsApiCalls] = useState<number | null>(null)
  const [ipqsCacheHits, setIpqsCacheHits] = useState<number | null>(null)
  const [results, setResults] = useState<AccountScanResult[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [page, setPage] = useState(0)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [sortBy, setSortBy] = useState<SortKey>(() => loadSortPref().key)
  const [sortDir, setSortDir] = useState<SortDir>(() => loadSortPref().dir)
  const loadTokenRef = useRef(0)

  useEffect(() => {
    const es = new EventSource('/api/scanner/stream')
    es.onmessage = (e: MessageEvent<string>) => {
      try {
        const d = JSON.parse(e.data) as {
          last_run_at?: string
          last_run_ipqs_api_calls?: number | null
          last_run_ipqs_cache_hits?: number | null
        }
        if (d.last_run_at) {
          setRefreshKey(Date.parse(d.last_run_at))
          setIpqsApiCalls(d.last_run_ipqs_api_calls ?? null)
          setIpqsCacheHits(d.last_run_ipqs_cache_hits ?? null)
        }
      } catch (err) {
        console.warn('ReviewLogTab SSE: malformed event payload', err)
      }
    }
    return () => es.close()
  }, [])

  const removeFromList = useCallback((accountId: string) => {
    void apiFetch(`/api/scanner/scan-results/${encodeURIComponent(accountId)}`, { method: 'DELETE' })
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`) })
      .catch((err) => {
        // Reload so the row the server kept reappears and matches the badge.
        console.warn('ReviewLogTab: remove failed', err)
        setRefreshKey((k) => k + 1)
      })
      .finally(refreshTabBadges)
    setResults((prev) => prev?.filter((r) => r.account_id !== accountId) ?? prev)
  }, [])

  const load = useCallback(async () => {
    const token = ++loadTokenRef.current
    try {
      const [scanRes, liveById] = await Promise.all([
        apiFetch('/api/scanner/scan-results'),
        fetchLiveAccountStatuses(),
      ])
      if (token !== loadTokenRef.current) return  // nosemgrep: ajinabraham.njsscan.crypto.timing_attack_node.node_timing_attack
      if (!scanRes.ok) { setLoadError(true); return }
      const scanResults = await scanRes.json() as AccountScanResult[]
      if (token !== loadTokenRef.current) return  // nosemgrep: ajinabraham.njsscan.crypto.timing_attack_node.node_timing_attack
      setLoadError(false)
      setResults(mergeLiveStatus(scanResults, liveById))
    } catch (err) {
      if (token !== loadTokenRef.current) return  // nosemgrep: ajinabraham.njsscan.crypto.timing_attack_node.node_timing_attack
      console.warn('ReviewLogTab: load failed', err)
      setLoadError(true)
    }
  }, [])

  useEffect(() => { setPage(0); load() }, [load, refreshKey])

  const performAction = async (accountId: string, type: ActionType, username: string | null) => {
    if (!confirm(`Perform action "${type}" on @${username ?? accountId}?`)) return
    setActionLoading(accountId)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, username }),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
      removeFromList(accountId)
      navigate(`/${hostname}/accounts/${accountId}`)
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Action failed'))
    } finally {
      setActionLoading(null)
    }
  }

  const reverseAction = async (accountId: string, action: ReverseAction, username: string | null) => {
    const label = action === 'unsuspend' ? 'Unsuspend' : 'Unsilence'
    if (!confirm(`${label} @${username ?? accountId}?`)) return
    setActionLoading(accountId)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username }),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
      removeFromList(accountId)
      navigate(`/${hostname}/accounts/${accountId}`)
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : `${label} failed`))
    } finally {
      setActionLoading(null)
    }
  }

  const approve = async (accountId: string, username: string | null) => {
    setActionLoading(accountId)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username }),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
      removeFromList(accountId)
      navigate(`/${hostname}/accounts/${accountId}`)
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Approve failed'))
    } finally {
      setActionLoading(null)
    }
  }

  const reject = async (accountId: string, username: string | null) => {
    if (!confirm(`Reject signup for @${username ?? accountId}? This will delete the pending account.`)) return
    setActionLoading(accountId)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username }),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
      removeFromList(accountId)
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Reject failed'))
    } finally {
      setActionLoading(null)
    }
  }

  const toggleRow = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  const setSort = useCallback((key: SortKey) => {
    if (key === sortBy) {
      const next = sortDir === 'desc' ? 'asc' : 'desc'
      setSortDir(next)
      saveSortPref(key, next)
    } else {
      const dir = DEFAULT_DIR[key]
      setSortBy(key)
      setSortDir(dir)
      saveSortPref(key, dir)
    }
    setPage(0)
  }, [sortBy, sortDir])

  const noActionResults = sortResults(results ?? [], sortBy, sortDir)
  const pageCount = Math.max(1, Math.ceil(noActionResults.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const pageStart = safePage * PAGE_SIZE
  const visible = noActionResults.slice(pageStart, pageStart + PAGE_SIZE)
  const latestScannedAt = noActionResults.reduce((m, r) => Math.max(m, r.scanned_at), 0)

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-gray-900">Review Log</h2>
        {results !== null && noActionResults.length > 0 && latestScannedAt > 0 && (
          <p className="text-xs text-gray-500 mt-0.5">
            Last scan · updated {formatDateTime(new Date(latestScannedAt * 1000))}
          </p>
        )}
      </div>

      {loadError ? (
        <p className="text-center py-12 text-red-400">Failed to load scan results.</p>
      ) : results === null ? (
        <p className="text-center py-12 text-gray-400">Loading…</p>
      ) : noActionResults.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl p-8 space-y-5">
          <div className="text-center space-y-1">
            <p className="text-2xl">🔍</p>
            <h3 className="font-semibold text-gray-800">No accounts to review</h3>
            <p className="text-sm text-gray-500">The scanner hasn't scanned any accounts yet.</p>
          </div>
          <div className="border-t border-gray-100 pt-5 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">How Review Log works</p>
            <HowReviewLogWorks />
          </div>
        </div>
      ) : (
        <div className="space-y-4">
        <details className="bg-white border border-gray-200 rounded-xl px-4 py-3 group">
          <summary className="text-xs font-semibold uppercase tracking-wide text-gray-400 cursor-pointer select-none marker:content-none flex items-center gap-2">
            <span className="text-gray-400 transition-transform group-open:rotate-90">▸</span>
            How Review Log works
          </summary>
          <div className="pt-3">
            <HowReviewLogWorks />
          </div>
        </details>
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="px-4 py-3 flex items-center gap-3 border-b border-gray-100 bg-gray-50">
            {(ipqsApiCalls || ipqsCacheHits) && (
              <p className="text-xs text-gray-500" title="IPQualityScore API calls vs cache hits">
                IPQS calls: {ipqsApiCalls ?? 0} API / {ipqsCacheHits ?? 0} cached
              </p>
            )}
            <div className="flex items-center gap-1 ml-auto">
              <span className="text-xs text-gray-400 mr-0.5">Sort:</span>
              {(['signup', 'score', 'username'] as const).map((key) => (
                <button
                  key={key}
                  onClick={() => setSort(key)}
                  className={`px-2 py-1 text-xs rounded-md transition-colors ${sortBy === key ? 'bg-indigo-100 text-indigo-700 font-medium' : 'text-gray-500 hover:bg-gray-100'}`}
                >
                  {(key === 'signup' ? 'Sign up' : key === 'score' ? 'Score' : 'Username') + (sortBy === key ? (sortDir === 'desc' ? ' ↓' : ' ↑') : '')}
                </button>
              ))}
            </div>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs text-gray-500 font-medium">
                <th className="px-4 py-2.5 text-left">Username</th>
                <th className="px-4 py-2.5 text-left">Score</th>
                <th className="px-4 py-2.5 text-left">Status</th>
                <th className="px-4 py-2.5 text-left">Scanned</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {visible.map((r) => {
                const isOpen = expanded.has(r.account_id)
                const s = r.account_status
                const busy = actionLoading === r.account_id
                return (
                  <Fragment key={r.account_id}>
                    <tr
                      className="cursor-pointer transition-colors hover:bg-gray-50"
                      onClick={() => toggleRow(r.account_id)}
                      tabIndex={0}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleRow(r.account_id) } }}
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="text-gray-400 text-xs select-none w-3 shrink-0">{isOpen ? '▾' : '▸'}</span>
                          <span className="font-mono text-xs text-gray-800 truncate">
                            @{r.username ?? r.account_id}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <ScoreBadge score={r.score} />
                      </td>
                      <td className="px-4 py-2.5">
                        <AccountStatusBadges status={r.account_status} hideActive />
                      </td>
                      <td className="px-4 py-2.5 text-gray-500 whitespace-nowrap text-xs">
                        {formatDateTime(new Date(r.scanned_at * 1000))}
                      </td>
                    </tr>
                    {r.invite_request && (
                      <tr key={`${r.account_id}-invite`} className="bg-gray-50">
                        <td colSpan={4} className="px-4 pt-1 pb-2">
                          <div className="relative mt-1">
                            <div className="absolute -top-2 left-4 w-0 h-0" style={{ borderLeft: '7px solid transparent', borderRight: '7px solid transparent', borderBottom: '8px solid #e5e7eb' }} />
                            <div className="absolute left-[19px] w-0 h-0" style={{ top: '-5px', borderLeft: '6px solid transparent', borderRight: '6px solid transparent', borderBottom: '7px solid #ffffff' }} />
                            <div className="bg-white border border-gray-200 rounded-xl text-xs text-gray-600 italic px-3 py-2 whitespace-pre-wrap">
                              {r.invite_request}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                    {isOpen && (
                      <tr key={`${r.account_id}-details`} className="bg-gray-50">
                        <td colSpan={4} className="px-4 pb-3 pt-1">
                          <div className="flex flex-col gap-2">
                            <div className="flex items-center justify-between gap-2">
                              <Link
                                to={`/${hostname}/accounts/${r.account_id}`}
                                className="text-xs text-indigo-600 hover:text-indigo-700"
                              >
                                View full account profile →
                              </Link>
                              <CopyResultsButton
                                getText={() => formatScanResultMarkdown({
                                  username: r.username,
                                  accountId: r.account_id,
                                  score: r.score,
                                  rawScore: r.raw_score,
                                  reasons: r.reasons,
                                  ipCountry: r.scan_ip_country,
                                  status: r.account_status,
                                  timestamp: r.scanned_at,
                                  ipReputation: r.ip_reputation,
                                  emailReputation: r.email_reputation,
                                  dns: r.dns,
                                })}
                              />
                            </div>
                            {(r.scan_ip_country || r.raw_score !== r.score) && (
                              <div className="flex flex-wrap gap-x-4 gap-y-0.5">
                                {r.scan_ip_country && (
                                  <span className="text-xs text-gray-500">
                                    <span className="text-gray-400">ip country</span> {countryFlag(r.scan_ip_country)} {r.scan_ip_country}
                                  </span>
                                )}
                                {r.raw_score !== r.score && (
                                  <span className="text-xs text-gray-500">
                                    <span className="text-gray-400">raw score</span> {r.raw_score}
                                  </span>
                                )}
                              </div>
                            )}
                            {r.reasons.length > 0 && (
                              <ul className="flex flex-col gap-0.5">
                                {r.reasons.map((reason, i) => (
                                  <li key={i} className="text-xs text-gray-500">{reason}</li>
                                ))}
                              </ul>
                            )}
                            <IpReputationPanel reputation={r.ip_reputation} fetchAccountIps={() => fetchAccountIps(r.account_id)} compact />
                            <EmailReputationPanel reputation={r.email_reputation} compact />
                            {r.dns && <DnsDetailsPanel dns={r.dns} compact />}
                            <div>
                              <p className="text-[10px] uppercase tracking-wide text-gray-500 font-semibold mb-1.5">Actions</p>
                              <div className="flex items-center gap-1 flex-wrap">
                                {!s.approved && (
                                  <>
                                    <button
                                      onClick={() => approve(r.account_id, r.username)}
                                      disabled={busy}
                                      className="px-2.5 py-1 bg-green-50 text-green-700 text-xs rounded-lg hover:bg-green-100 disabled:opacity-50"
                                    >
                                      Approve
                                    </button>
                                    <button
                                      onClick={() => reject(r.account_id, r.username)}
                                      disabled={busy}
                                      className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200 disabled:opacity-50"
                                    >
                                      Reject
                                    </button>
                                  </>
                                )}
                                {s.silenced
                                  ? <button
                                      onClick={() => reverseAction(r.account_id, 'unsilence', r.username)}
                                      disabled={busy}
                                      className="px-2.5 py-1 bg-orange-500 text-white text-xs font-medium rounded-lg hover:bg-orange-600 disabled:opacity-50"
                                    >
                                      Unsilence
                                    </button>
                                  : <button
                                      onClick={() => performAction(r.account_id, 'silence', r.username)}
                                      disabled={busy}
                                      className="px-2.5 py-1 bg-orange-50 text-orange-700 text-xs rounded-lg hover:bg-orange-100 disabled:opacity-50"
                                    >
                                      Silence
                                    </button>
                                }
                                {s.disabled
                                  ? <span className="px-2.5 py-1 bg-gray-500 text-white text-xs font-medium rounded-lg" title="Can only be unfrozen on the Mastodon account page">Frozen</span>
                                  : <button
                                      onClick={() => performAction(r.account_id, 'disable', r.username)}
                                      disabled={busy}
                                      className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200 disabled:opacity-50"
                                    >
                                      Freeze
                                    </button>
                                }
                                {s.suspended
                                  ? <button
                                      onClick={() => reverseAction(r.account_id, 'unsuspend', r.username)}
                                      disabled={busy}
                                      className="px-2.5 py-1 bg-red-600 text-white text-xs font-medium rounded-lg hover:bg-red-700 disabled:opacity-50"
                                    >
                                      Unsuspend
                                    </button>
                                  : <button
                                      onClick={() => performAction(r.account_id, 'suspend', r.username)}
                                      disabled={busy}
                                      className="px-2.5 py-1 bg-red-50 text-red-700 text-xs rounded-lg hover:bg-red-100 disabled:opacity-50"
                                    >
                                      Suspend
                                    </button>
                                }
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>

          {pageCount > 1 && (
            <div className="border-t border-gray-100 px-4 py-3 flex items-center justify-between">
              <span className="text-xs text-gray-400">
                {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, noActionResults.length)} of {noActionResults.length}
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={safePage === 0}
                  className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Previous
                </button>
                <button
                  onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                  disabled={safePage >= pageCount - 1}
                  className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
        </div>
      )}
    </div>
  )
}
