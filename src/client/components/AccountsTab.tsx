import { useCallback, useEffect, useState, FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { apiFetch, parseApiError, friendlyApiError, wasElevationHandled } from '../lib/api.ts'
import { formatDate } from '../lib/formatDate.ts'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'

function InviteText({ text }: { text: string }) {
  const URL_RE = /https?:\/\/[^\s]+/g
  return (
    <>
      {text.split('\n\n').map((para, pi) => {
        const nodes: React.ReactNode[] = []
        let last = 0
        let m: RegExpExecArray | null
        URL_RE.lastIndex = 0
        while ((m = URL_RE.exec(para)) !== null) {  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
          if (m.index > last) nodes.push(para.slice(last, m.index))
          nodes.push(<a key={m.index} href={m[0]} target="_blank" rel="noreferrer" className="text-indigo-500 hover:text-indigo-700 underline not-italic">{m[0]}</a>)
          last = m.index + m[0].length
        }
        if (last < para.length) nodes.push(para.slice(last))
        return <p key={pi} className={pi > 0 ? 'mt-1.5' : ''}>{nodes}</p>
      })}
    </>
  )
}

interface AdminAccount {
  id: string
  username: string
  domain: string | null
  created_at: string
  email: string
  ip: string | null
  role: { name: string } | null
  confirmed: boolean
  suspended: boolean
  silenced: boolean
  disabled: boolean
  approved: boolean
  invite_request: string | null
  account: {
    display_name: string
    avatar: string
    followers_count: number
    following_count: number
    statuses_count: number
  }
}


type Filter = 'all' | 'pending' | 'suspended' | 'silenced' | 'disabled'

const FILTER_OPTIONS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'silenced', label: 'Silenced' },
  { value: 'disabled', label: 'Disabled/Frozen' },
]

export default function AccountsTab({ instanceUrl }: { instanceUrl: string }) {
  const demoMode = (() => { try { return localStorage.getItem('demoMode') === '1' } catch { return false } })()
  const [searchParams, setSearchParams] = useSearchParams()
  const [accounts, setAccounts] = useState<AdminAccount[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const urlFilter = searchParams.get('filter')
  const [filter, setFilterState] = useState<Filter>(
    FILTER_OPTIONS.some((o) => o.value === urlFilter) ? (urlFilter as Filter) : 'all'
  )
  const urlSearch = searchParams.get('q') ?? ''
  const [search, setSearch] = useState(urlSearch)
  const [searchInput, setSearchInput] = useState(urlSearch)

  const setFilter = (value: Filter) => {
    setFilterState(value)
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      if (value === 'all') next.delete('filter')
      else next.set('filter', value)
      return next
    }, { replace: true })
  }
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [cursorHistory, setCursorHistory] = useState<string[]>([])
  const [nextMaxId, setNextMaxId] = useState<string | null>(null)
  const [pendingCount, setPendingCount] = useState<number | null>(null)

  const fetchAccounts = useCallback(async (maxId?: string) => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ limit: '20' })
      if (filter === 'pending') params.set('pending', 'true')
      if (filter === 'suspended') params.set('suspended', 'true')
      if (filter === 'silenced') params.set('silenced', 'true')
      if (filter === 'disabled') params.set('disabled', 'true')
      if (search) params.set('username', search)
      if (maxId) params.set('max_id', maxId)

      const res = await apiFetch(`/api/admin/accounts?${params}`)
      if (!res.ok) throw new Error(await parseApiError(res))
      const { data, nextMaxId: next } = await res.json()
      setAccounts(data)
      setNextMaxId(next ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load accounts')
    } finally {
      setLoading(false)
    }
  }, [filter, search])

  const goNext = () => {
    if (!nextMaxId) return
    setCursorHistory((h) => [...h, nextMaxId])
    fetchAccounts(nextMaxId)
  }

  const goPrev = () => {
    const newHistory = cursorHistory.slice(0, -1)
    setCursorHistory(newHistory)
    fetchAccounts(newHistory[newHistory.length - 1])
  }

  const goFirst = () => {
    setCursorHistory([])
    fetchAccounts()
  }

  useEffect(() => {
    setCursorHistory([])
    fetchAccounts()
  }, [fetchAccounts])

  useEffect(() => {
    apiFetch('/api/admin/accounts?pending=true&limit=200')
      .then((r) => r.ok ? r.json() : null)
      .then((json) => { if (json?.data) setPendingCount(json.data.length) })
      .catch(() => {})
  }, [])

  const performAction = async (accountId: string, type: string, username?: string) => {
    if (!confirm(`Perform action "${type}" on this account?`)) return
    setActionLoading(accountId)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      await fetchAccounts(cursorHistory[cursorHistory.length - 1])
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Action failed'))
    } finally {
      setActionLoading(null)
    }
  }

  const reverseAction = async (accountId: string, action: 'unsuspend' | 'unsilence', username: string) => {
    const label = action === 'unsuspend' ? 'Unsuspend' : 'Unsilence'
    if (!confirm(`${label} this account?`)) return
    setActionLoading(accountId)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      await fetchAccounts(cursorHistory[cursorHistory.length - 1])
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : `${label} failed`))
    } finally {
      setActionLoading(null)
    }
  }

  const approve = async (accountId: string, username: string) => {
    setActionLoading(accountId)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      await fetchAccounts(cursorHistory[cursorHistory.length - 1])
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Approve failed'))
    } finally {
      setActionLoading(null)
    }
  }

  const reject = async (accountId: string, username: string) => {
    if (!confirm(`Reject signup for @${username}? This will delete the pending account.`)) return
    setActionLoading(accountId)
    try {
      const res = await apiFetch(`/api/admin/accounts/${accountId}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      await fetchAccounts(cursorHistory[cursorHistory.length - 1])
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Reject failed'))
    } finally {
      setActionLoading(null)
    }
  }

  const blockEmailDomain = async (email: string) => {
    const domain = email.split('@')[1]
    if (!domain) return
    if (!confirm(`Block all signups from email domain "${domain}"?`)) return
    try {
      const res = await apiFetch('/api/admin/email_domain_blocks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to block email domain'))
    }
  }

  const handleSearch = (e: FormEvent) => {
    e.preventDefault()
    setSearch(searchInput)
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      if (searchInput) next.set('q', searchInput)
      else next.delete('q')
      return next
    }, { replace: true })
  }

  const clearSearch = () => {
    setSearchInput('')
    setSearch('')
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('q')
      return next
    }, { replace: true })
  }

  const pageStart = cursorHistory.length * 20 + 1
  const pageEnd = cursorHistory.length * 20 + accounts.length
  const paginationBar = !loading && (cursorHistory.length > 0 || nextMaxId) ? (
    <div className="flex items-center justify-between">
      <div className="flex gap-2">
        {cursorHistory.length > 0 && (
          <button onClick={goFirst} className="px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50">« First</button>
        )}
        <button
          onClick={goPrev}
          disabled={cursorHistory.length === 0}
          className="px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          ← Previous
        </button>
      </div>
      <span className="text-xs text-gray-400">
        {accounts.length > 0 ? `${pageStart}–${pageEnd}` : `Page ${cursorHistory.length + 1}`}
      </span>
      <button
        onClick={goNext}
        disabled={!nextMaxId}
        className="px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        Next →
      </button>
    </div>
  ) : null

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-baseline gap-2">
          <h2 className="text-xl font-bold text-gray-900">Accounts</h2>
          <a
            href={(() => {
              const p = new URLSearchParams({ origin: 'local', order: 'recent' })
              const statusMap: Record<Filter, string> = { all: 'active', pending: 'pending_review', suspended: 'suspended', silenced: 'silenced', disabled: 'disabled' }
              p.set('status', statusMap[filter])
              if (search) p.set('username', search)
              return `${instanceUrl}/admin/accounts?${p}`
            })()}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-gray-400 hover:text-indigo-600 transition-colors"
          >
            server list
          </a>
        </div>

      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3 mb-4 items-start">
        <div className="overflow-x-auto w-full sm:w-auto">
          <div className="flex gap-1 bg-white border border-gray-200 rounded-lg p-1 w-max">
            {FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                onClick={() => setFilter(opt.value)}
                className={`px-3 py-1 rounded text-sm font-medium transition-colors whitespace-nowrap ${
                  filter === opt.value
                    ? 'bg-indigo-600 text-white'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                {opt.label}
                {opt.value === 'pending' && pendingCount !== null && pendingCount > 0 && (
                  <span className={`ml-1.5 text-xs px-1.5 py-0.5 rounded-full font-semibold ${filter === 'pending' ? 'bg-white/20 text-white' : 'bg-yellow-100 text-yellow-700'}`}>
                    {pendingCount >= 200 ? '200+' : pendingCount}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSearch} className="flex gap-2">
          <div className="relative">
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search username..."
              className="px-3 py-1.5 pr-7 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            {searchInput && (
              <button
                type="button"
                onClick={clearSearch}
                aria-label="Clear search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
          <button
            type="submit"
            className="px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-sm hover:bg-gray-50"
          >
            Search
          </button>
        </form>
      </div>

      {paginationBar && <div className="mb-4">{paginationBar}</div>}

      {loading && (
        <div className="text-center py-12 text-gray-400">Loading accounts...</div>
      )}

      {error && <ApiErrorMessage error={error} />}

      {!loading && !error && accounts.length === 0 && (
        <div className="text-center py-12 text-gray-400">No accounts found</div>
      )}

      {!loading && accounts.length > 0 && (
        <div className="space-y-2">
          {accounts.map((acc) => (
            <div
              key={acc.id}
              className="bg-white border border-gray-200 rounded-xl p-4 flex flex-col sm:flex-row items-start gap-3 sm:gap-4"
            >
              <div className="flex items-start gap-3 w-full sm:flex-1 min-w-0">
                <img
                  src={acc.account.avatar}
                  alt=""
                  className="w-10 h-10 rounded-full shrink-0 bg-gray-100"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Link
                      to={`/${new URL(instanceUrl).hostname}/accounts/${acc.id}`}
                      className="font-semibold text-gray-900 text-sm hover:text-indigo-600 transition-colors"
                    >
                      {acc.account.display_name || acc.username}
                    </Link>
                    <a
                      href={`${instanceUrl}/admin/accounts/${acc.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-gray-300 hover:text-indigo-400 transition-colors"
                      title="View on server"
                    >
                      <svg className="w-4 h-4 inline" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                      </svg>
                    </a>
                    <span className="text-gray-400 text-xs">@{acc.username}{acc.domain ? `@${acc.domain}` : ''}</span>
                    {acc.role && (
                      <span className="bg-purple-100 text-purple-700 text-xs px-2 py-0.5 rounded-full">
                        {acc.role.name}
                      </span>
                    )}
                    {!acc.approved && (
                      <span className="bg-yellow-100 text-yellow-700 text-xs px-2 py-0.5 rounded-full">
                        Pending
                      </span>
                    )}
                    {acc.suspended && (
                      <span className="bg-red-100 text-red-700 text-xs px-2 py-0.5 rounded-full">
                        Suspended
                      </span>
                    )}
                    {acc.silenced && (
                      <span className="bg-orange-100 text-orange-700 text-xs px-2 py-0.5 rounded-full">
                        Silenced
                      </span>
                    )}
                    {acc.disabled && (
                      <span className="bg-gray-100 text-gray-600 text-xs px-2 py-0.5 rounded-full" title="Can only be unfrozen on the Mastodon account page">
                        Disabled/Frozen
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-gray-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                    {acc.email && (
                      <>
                        <span className={demoMode ? 'blur-sm select-none' : ''}>{acc.email}</span>
                        {acc.confirmed
                          ? <span className="text-gray-300 text-xs">email confirmed</span>
                          : <span className="bg-yellow-100 text-yellow-700 px-1.5 py-0.5 rounded text-xs">email unconfirmed</span>
                        }
                        <button
                          onClick={() => blockEmailDomain(acc.email)}
                          className="text-gray-400 hover:text-red-600 hover:bg-red-50 px-1 py-0.5 rounded transition-colors cursor-pointer"
                          title={`Block email domain @${acc.email.split('@')[1]}`}
                        >
                          ✕ block domain
                        </button>
                        <span>·</span>
                      </>
                    )}
                    <span>{acc.account.followers_count} followers · {acc.account.following_count} following · {acc.account.statuses_count} posts</span>
                    <span>· Joined {formatDate(new Date(acc.created_at))}</span>
                    {acc.ip && <span>· IP: <a href={`https://www.ipqualityscore.com/free-ip-lookup-proxy-vpn-test/lookup/${acc.ip}`} target="_blank" rel="noreferrer" className="text-indigo-500 hover:text-indigo-700 underline">{acc.ip}</a></span>}
                  </div>
                  {!acc.approved && acc.invite_request && (
                    <div className="mt-2 relative">
                      <div className="absolute -top-2 left-4 w-0 h-0" style={{ borderLeft: '7px solid transparent', borderRight: '7px solid transparent', borderBottom: '8px solid #e5e7eb' }} />
                      <div className="absolute left-[19px] w-0 h-0" style={{ top: '-5px', borderLeft: '6px solid transparent', borderRight: '6px solid transparent', borderBottom: '7px solid #f9fafb' }} />
                      <div className="bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-600 italic px-3 py-2">
                        <InviteText text={acc.invite_request} />
                      </div>
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1 flex-wrap w-full sm:w-auto shrink-0">
                {!acc.domain && !acc.approved && (
                  <>
                    <button
                      onClick={() => approve(acc.id, acc.username)}
                      disabled={actionLoading === acc.id}
                      className="px-2.5 py-1 bg-green-50 text-green-700 text-xs rounded-lg hover:bg-green-100 disabled:opacity-50 cursor-pointer"
                    >
                      Approve
                    </button>
                    <button
                      onClick={() => reject(acc.id, acc.username)}
                      disabled={actionLoading === acc.id}
                      className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200 disabled:opacity-50 cursor-pointer"
                    >
                      Reject
                    </button>
                  </>
                )}
                {acc.silenced
                  ? <button
                      onClick={() => reverseAction(acc.id, 'unsilence', acc.username)}
                      disabled={actionLoading === acc.id}
                      className="px-2.5 py-1 bg-orange-500 text-white text-xs font-medium rounded-lg hover:bg-orange-600 disabled:opacity-50 cursor-pointer"
                    >
                      Unsilence
                    </button>
                  : !acc.approved ? null : <button
                      onClick={() => performAction(acc.id, 'silence', acc.username)}
                      disabled={actionLoading === acc.id}
                      className="px-2.5 py-1 bg-orange-50 text-orange-700 text-xs rounded-lg hover:bg-orange-100 disabled:opacity-50 cursor-pointer"
                    >
                      Silence
                    </button>
                }
                {acc.disabled
                  ? <span className="px-2.5 py-1 bg-gray-500 text-white text-xs font-medium rounded-lg" title="Can only be unfrozen on the Mastodon account page">Disabled/Frozen</span>
                  : !acc.approved ? null : <button
                      onClick={() => performAction(acc.id, 'disable', acc.username)}
                      disabled={actionLoading === acc.id}
                      className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200 disabled:opacity-50 cursor-pointer"
                    >
                      Disable/Freeze
                    </button>
                }
                {acc.suspended
                  ? <button
                      onClick={() => reverseAction(acc.id, 'unsuspend', acc.username)}
                      disabled={actionLoading === acc.id}
                      className="px-2.5 py-1 bg-red-600 text-white text-xs font-medium rounded-lg hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                    >
                      Unsuspend
                    </button>
                  : !acc.approved ? null : <button
                      onClick={() => performAction(acc.id, 'suspend', acc.username)}
                      disabled={actionLoading === acc.id}
                      className="px-2.5 py-1 bg-red-50 text-red-700 text-xs rounded-lg hover:bg-red-100 disabled:opacity-50 cursor-pointer"
                    >
                      Suspend
                    </button>
                }
              </div>
            </div>
          ))}
        </div>
      )}

      {paginationBar && <div className="mt-4">{paginationBar}</div>}
    </div>
  )
}
