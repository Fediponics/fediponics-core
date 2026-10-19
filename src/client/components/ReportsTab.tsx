import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch, parseApiError, friendlyApiError, wasElevationHandled } from '../lib/api.ts'
import { refreshTabBadges } from '../lib/useTabBadges.ts'
import { sanitizeHtml, safeHref } from '../lib/sanitize.ts'
import { formatDate, formatDateTime } from '../lib/formatDate.ts'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'

interface MediaAttachment {
  id: string
  type: 'image' | 'video' | 'gifv' | 'audio' | 'unknown'
  url: string
  preview_url: string
  description: string | null
}

function VideoMediaItem({ m }: { m: MediaAttachment }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [volume, setVolume] = useState(0)
  const [isMuted, setIsMuted] = useState(true)
  const [isPlaying, setIsPlaying] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    video.muted = true
    video.volume = 0

    const handlePlay = () => setIsPlaying(true)
    const handlePause = () => setIsPlaying(false)

    video.addEventListener('play', handlePlay)
    video.addEventListener('pause', handlePause)

    return () => {
      video.removeEventListener('play', handlePlay)
      video.removeEventListener('pause', handlePause)
    }
  }, [])

  const togglePlay = () => {
    if (videoRef.current) {
      if (videoRef.current.paused) {
        videoRef.current.play()
      } else {
        videoRef.current.pause()
      }
    }
  }

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const vol = parseFloat(e.target.value)
    setVolume(vol)
    if (videoRef.current) {
      videoRef.current.volume = vol
      if (vol > 0 && isMuted) {
        videoRef.current.muted = false
        setIsMuted(false)
      }
    }
  }

  const toggleMute = () => {
    if (videoRef.current) {
      const newMuted = !isMuted
      videoRef.current.muted = newMuted
      setIsMuted(newMuted)
    }
  }

  return (
    <div key={m.id} className="mt-2">
      <video
        ref={videoRef}
        src={m.url}
        className="max-w-96 max-h-40 rounded-lg border border-gray-200 bg-black"
      />
      <div className="flex items-center gap-3 mt-2 bg-gray-100 p-2 rounded-lg">
        <button
          onClick={togglePlay}
          className="px-3 py-1.5 text-xs rounded font-medium bg-gray-600 text-white hover:bg-gray-700 transition-colors"
        >
          {isPlaying ? '⏸ Pause' : '▶ Play'}
        </button>
        <button
          onClick={toggleMute}
          className="px-2 py-1.5 text-xs rounded font-medium bg-gray-600 text-white hover:bg-gray-700 transition-colors"
        >
          {isMuted ? '🔇' : '🔊'}
        </button>
        <input
          type="range"
          min="0"
          max="1"
          step="0.1"
          value={volume}
          onChange={handleVolumeChange}
          className="flex-1 max-w-xs"
        />
      </div>
    </div>
  )
}

interface MediaAttachment {
  id: string
  type: 'image' | 'video' | 'gifv' | 'audio' | 'unknown'
  url: string
  preview_url: string
  description: string | null
}

interface Status {
  id: string
  content: string
  created_at: string
  url: string
  sensitive: boolean
  spoiler_text: string
  media_attachments: MediaAttachment[]
}

interface AdminReport {
  id: string
  action_taken: boolean
  action_taken_at: string | null
  category: string
  comment: string
  forwarded: boolean
  created_at: string
  status_ids?: string[] | null
  statuses?: Status[] | null
  rule_ids?: string[] | null
  rules?: { id: string; text: string }[] | null
  target_account: {
    id: string
    username: string
    domain: string | null
    strikes_count?: number
    account: {
      display_name: string
      avatar: string
    }
  }
  assigned_account: null | { username: string }
  account: {
    id: string
    username: string
    domain: string | null
  }
}

interface SearchTarget {
  id: string
  username: string
  domain: string | null
}

function parseHandle(input: string): { username?: string; domain?: string } {
  const trimmed = input.trim().replace(/^@/, '')
  if (trimmed.includes('@')) {
    const [username, domain] = trimmed.split('@', 2)
    return { username: username || undefined, domain: domain || undefined }
  }
  if (trimmed.includes('.') && !trimmed.includes(' ')) {
    return { domain: trimmed }
  }
  return { username: trimmed }
}

export default function ReportsTab({ instanceUrl }: { instanceUrl: string }) {
  const [reports, setReports] = useState<AdminReport[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showResolved, setShowResolved] = useState(false)
  const [reporterFilter, setReporterFilter] = useState<'all' | 'local' | 'remote'>('all')
  const [targetFilter, setTargetFilter] = useState<'all' | 'local' | 'remote'>('all')
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [cursorHistory, setCursorHistory] = useState<string[]>([])
  const [nextMaxId, setNextMaxId] = useState<string | null>(null)
  const [searchInput, setSearchInput] = useState('')
  const [searchTarget, setSearchTarget] = useState<SearchTarget | null>(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const [expandedPosts, setExpandedPosts] = useState<Record<string, Status[] | 'loading' | 'error'>>({})
  const [hoveredReportId, setHoveredReportId] = useState<string | null>(null)

  const fetchReports = useCallback(async (maxId?: string, targetAccountId?: string) => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ limit: '20' })
      if (showResolved) params.set('resolved', 'true')
      if (maxId) params.set('max_id', maxId)
      if (targetAccountId) params.set('target_account_id', targetAccountId)
      const res = await apiFetch(`/api/admin/reports?${params}`)
      if (!res.ok) throw new Error(await parseApiError(res))
      const { data, nextMaxId: next } = await res.json()
      setReports(data)
      setNextMaxId(next ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load reports')
    } finally {
      setLoading(false)
    }
  }, [showResolved])

  const goNext = () => {
    if (!nextMaxId) return
    setCursorHistory((h) => [...h, nextMaxId])
    fetchReports(nextMaxId, searchTarget?.id)
  }

  const goPrev = () => {
    const newHistory = cursorHistory.slice(0, -1)
    setCursorHistory(newHistory)
    fetchReports(newHistory[newHistory.length - 1], searchTarget?.id)
  }

  const goFirst = () => {
    setCursorHistory([])
    fetchReports(undefined, searchTarget?.id)
  }

  useEffect(() => {
    setCursorHistory([])
    fetchReports(undefined, searchTarget?.id)
  }, [fetchReports, searchTarget])

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault()
    const query = searchInput.trim()
    if (!query) return

    setSearchLoading(true)
    setSearchError('')
    try {
      const { username, domain } = parseHandle(query)
      const params = new URLSearchParams({ limit: '1' })
      if (username) params.set('username', username)
      if (domain) params.set('by_domain', domain)
      const res = await apiFetch(`/api/admin/accounts?${params}`)
      if (!res.ok) throw new Error(await parseApiError(res))
      const { data } = await res.json()
      if (!data || data.length === 0) {
        setSearchError('No account found')
        return
      }
      const acct = data[0]
      setSearchTarget({ id: acct.id, username: acct.username, domain: acct.domain })
      setCursorHistory([])
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Search failed')
    } finally {
      setSearchLoading(false)
    }
  }

  const clearSearch = () => {
    setSearchTarget(null)
    setSearchInput('')
    setSearchError('')
    setCursorHistory([])
    searchRef.current?.focus()
  }

  const filteredReports = reports.filter((report) => {
    if (reporterFilter === 'local' && report.account.domain !== null) return false
    if (reporterFilter === 'remote' && report.account.domain === null) return false
    if (targetFilter === 'local' && report.target_account.domain !== null) return false
    if (targetFilter === 'remote' && report.target_account.domain === null) return false
    return true
  })

  const sanitizedExpandedPosts = useMemo(() => {
    const result: Record<string, string[]> = {}
    for (const [id, val] of Object.entries(expandedPosts)) {
      if (Array.isArray(val)) {
        result[id] = val.map(s => sanitizeHtml(s.content))
      }
    }
    return result
  }, [expandedPosts])

  const pageStart = cursorHistory.length * 20 + 1
  const pageEnd = cursorHistory.length * 20 + reports.length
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
        {reports.length > 0 ? `${pageStart}–${pageEnd}` : `Page ${cursorHistory.length + 1}`}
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
        <h2 className="text-xl font-bold text-gray-900">Reports</h2>
        <div className="flex items-center gap-3 flex-wrap justify-end">
          <label className="text-xs text-gray-500">Reporter</label>
          <select
            value={reporterFilter}
            onChange={(e) => setReporterFilter(e.target.value as 'all' | 'local' | 'remote')}
            className="text-sm border border-gray-200 rounded-lg px-2 py-1 text-gray-700"
          >
            <option value="all">All</option>
            <option value="local">Local</option>
            <option value="remote">Remote</option>
          </select>
          <label className="text-xs text-gray-500">Target</label>
          <select
            value={targetFilter}
            onChange={(e) => setTargetFilter(e.target.value as 'all' | 'local' | 'remote')}
            className="text-sm border border-gray-200 rounded-lg px-2 py-1 text-gray-700"
          >
            <option value="all">All</option>
            <option value="local">Local</option>
            <option value="remote">Remote</option>
          </select>
          <label className="flex items-center gap-2 text-sm text-gray-600 cursor-pointer">
            <input
              type="checkbox"
              checked={showResolved}
              onChange={(e) => setShowResolved(e.target.checked)}
              className="rounded"
            />
            Show resolved
          </label>

        </div>
      </div>

      <form onSubmit={handleSearch} className="flex items-center gap-2 mb-4">
        <input
          ref={searchRef}
          type="text"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search by @user, @user@domain, or domain.com"
          className="flex-1 text-sm border border-gray-200 rounded-lg px-3 py-1.5 text-gray-700 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-300"
        />
        <button
          type="submit"
          disabled={searchLoading || !searchInput.trim()}
          className="px-3 py-1.5 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {searchLoading ? 'Searching…' : 'Search'}
        </button>
      </form>

      {searchError && (
        <div className="bg-red-50 text-red-700 px-3 py-2 rounded-lg text-sm mb-4">{searchError}</div>
      )}

      {searchTarget && (
        <div className="flex items-center gap-2 mb-4">
          <span className="text-xs text-gray-500">Showing reports about</span>
          <span className="inline-flex items-center gap-1.5 bg-indigo-50 text-indigo-700 text-xs font-medium px-2.5 py-1 rounded-full">
            @{searchTarget.username}{searchTarget.domain ? `@${searchTarget.domain}` : ''}
            <button onClick={clearSearch} className="hover:text-indigo-900 leading-none" aria-label="Clear search">✕</button>
          </span>
        </div>
      )}

      {paginationBar && <div className="mb-4">{paginationBar}</div>}

      {loading && <div className="text-center py-12 text-gray-400">Loading reports...</div>}
      {error && <ApiErrorMessage error={error} />}

      {!loading && !error && filteredReports.length === 0 && (
        <div className="text-center py-12 text-gray-400">
          {reports.length > 0
            ? 'No reports match the current filters'
            : searchTarget
            ? `No ${showResolved ? 'resolved' : 'open'} reports for this account`
            : showResolved ? 'No resolved reports' : 'No open reports'}
        </div>
      )}

      {!loading && filteredReports.length > 0 && (
        <div className="space-y-3">
          {filteredReports.map((report) => (
            <Link
              key={report.id}
              to={`/${new URL(instanceUrl).hostname}/reports/${report.id}`}
              className={`block bg-white border rounded-xl p-4 no-underline transition-shadow hover:shadow-md ${
                report.action_taken ? 'border-gray-200 opacity-75' : 'border-orange-200'
              }`}
            >
              <div className="flex items-start gap-4">
                <img
                  src={report.target_account.account.avatar}
                  alt=""
                  className="w-10 h-10 rounded-full shrink-0 bg-gray-100 transition-all"
                  onMouseEnter={() => setHoveredReportId(report.id)}
                  onMouseLeave={() => setHoveredReportId(null)}
                  style={{
                    filter: hoveredReportId === report.id ? 'grayscale(0) blur(0px)' : 'grayscale(1) blur(4px)',
                  }}
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    <span className="font-semibold text-sm text-gray-900">
                      {report.target_account.account.display_name || report.target_account.username}
                    </span>
                    <span className="text-gray-400 text-xs">
                      @{report.target_account.username}
                      {report.target_account.domain ? `@${report.target_account.domain}` : ''}
                    </span>
                    <span className="bg-blue-100 text-blue-700 text-xs px-2 py-0.5 rounded-full capitalize">
                      {report.category}
                    </span>
                    {(report.target_account.strikes_count ?? 0) > 0 && (
                      <span className="bg-red-100 text-red-700 text-xs px-2 py-0.5 rounded-full">
                        {report.target_account.strikes_count} strike{report.target_account.strikes_count !== 1 ? 's' : ''}
                      </span>
                    )}
                    {report.action_taken && (
                      <span className="bg-green-100 text-green-700 text-xs px-2 py-0.5 rounded-full">
                        Resolved
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500">
                    Reported by @{report.account.username}
                    {report.account.domain ? `@${report.account.domain}` : ''} ·{' '}
                    {formatDate(new Date(report.created_at))}
                    {((report.statuses && report.statuses.length > 0) || (report.status_ids && report.status_ids.length > 0)) &&
                      ` · ${(report.statuses?.length ?? 0) || (report.status_ids?.length ?? 0)} post(s)`}
                    {' · '}
                    <a
                      href={`${instanceUrl}/admin/reports/${report.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:underline text-indigo-500"
                    >
                      View on instance
                    </a>
                  </p>
                  {report.comment && (
                    <p className="text-sm text-gray-700 mt-2 bg-gray-50 rounded-lg p-2">
                      {report.comment}
                    </p>
                  )}
                </div>
                <div className="flex flex-col gap-2 shrink-0">
                  {report.status_ids && report.status_ids.length > 0 && (
                    <button
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); togglePosts(report) }}
                      className="px-3 py-1.5 text-xs rounded-lg font-medium bg-gray-100 text-gray-700 hover:bg-gray-200"
                    >
                      {expandedPosts[report.id] && expandedPosts[report.id] !== 'loading' && expandedPosts[report.id] !== 'error'
                        ? 'Hide posts'
                        : `Show ${report.status_ids.length} post${report.status_ids.length !== 1 ? 's' : ''}`}
                    </button>
                  )}
                  <button
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggleResolve(report) }}
                    disabled={actionLoading === report.id}
                    className={`px-3 py-1.5 text-xs rounded-lg font-medium disabled:opacity-50 ${
                      report.action_taken
                        ? 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                        : 'bg-green-600 text-white hover:bg-green-700'
                    }`}
                  >
                    {report.action_taken ? 'Reopen' : 'Resolve'}
                  </button>
                </div>
              </div>
              {expandedPosts[report.id] === 'loading' && (
                <div className="mt-3 text-xs text-gray-400">Loading posts…</div>
              )}
              {expandedPosts[report.id] === 'error' && (
                <div className="mt-3 text-xs text-red-500">Failed to load posts.</div>
              )}
              {Array.isArray(expandedPosts[report.id]) && (
                <div className="mt-3 space-y-2 border-t border-gray-100 pt-3">
                  {(expandedPosts[report.id] as Status[]).map((status, i) => (
                    <div key={status.id} className="bg-gray-50 rounded-lg p-3">
                      {status.spoiler_text && (
                        <p className="text-xs font-medium text-gray-600 mb-1">{status.spoiler_text}</p>
                      )}
                      <div
                        className="text-sm text-gray-800 [&_a]:text-indigo-600 [&_a]:underline [&_p]:mb-1 last:[&_p]:mb-0"
                        dangerouslySetInnerHTML={{ __html: sanitizedExpandedPosts[report.id]?.[i] ?? '' }}
                      />
                      {status.media_attachments.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {status.media_attachments.map((m) => (
                            m.type === 'image' || m.type === 'gifv' ? (
                              <a key={m.id} href={safeHref(m.url)} target="_blank" rel="noreferrer">
                                <img
                                  src={m.preview_url}
                                  alt={m.description ?? ''}
                                  className="max-h-40 rounded-lg object-cover border border-gray-200"
                                />
                              </a>
                            ) : m.type === 'video' ? (
                              <VideoMediaItem key={m.id} m={m} />
                            ) : m.type === 'audio' ? (
                              <div key={m.id} className="mt-2">
                                <audio
                                  src={m.url}
                                  controls
                                  className="w-96"
                                />
                              </div>
                            ) : (
                              <a key={m.id} href={safeHref(m.url)} target="_blank" rel="noreferrer"
                                className="text-xs text-indigo-600 underline">
                                [{m.type} attachment]
                              </a>
                            )
                          ))}
                        </div>
                      )}
                      <p className="text-xs text-gray-400 mt-1">
                        <a href={safeHref(status.url)} target="_blank" rel="noreferrer" className="hover:underline">
                          {formatDateTime(new Date(status.created_at))}
                        </a>
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </Link>
          ))}
        </div>
      )}

      {paginationBar && <div className="mt-4">{paginationBar}</div>}
    </div>
  )

  async function togglePosts(report: AdminReport) {
    if (!report.status_ids || report.status_ids.length === 0) return
    if (expandedPosts[report.id]) {
      setExpandedPosts((prev) => { const next = { ...prev }; delete next[report.id]; return next })
      return
    }
    setExpandedPosts((prev) => ({ ...prev, [report.id]: 'loading' }))
    try {
      const statuses = await Promise.all(
        report.status_ids.map(async (sid) => {
          const res = await apiFetch(`/api/statuses/${sid}`)
          if (!res.ok) throw new Error(`${res.status}`)
          return res.json() as Promise<Status>
        })
      )
      setExpandedPosts((prev) => ({ ...prev, [report.id]: statuses }))
    } catch {
      setExpandedPosts((prev) => ({ ...prev, [report.id]: 'error' }))
    }
  }

  async function toggleResolve(report: AdminReport) {
    setActionLoading(report.id)
    try {
      const action = report.action_taken ? 'reopen' : 'resolve'
      const res = await apiFetch(`/api/admin/reports/${report.id}/${action}`, { method: 'POST' })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      await fetchReports(cursorHistory[cursorHistory.length - 1], searchTarget?.id)
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Action failed'))
    } finally {
      setActionLoading(null)
      refreshTabBadges()
    }
  }
}
