import { useEffect, useState, FormEvent } from 'react'
import { apiFetch, parseApiError, friendlyApiError } from '../lib/api.ts'
import { formatDate } from '../lib/formatDate.ts'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'

interface IpBlock {
  id: string
  ip: string
  severity: 'sign_up_requires_approval' | 'sign_up_block' | 'no_access'
  comment: string
  created_at: string
  expires_at: string | null
}

interface BulkResult {
  ip: string
  ok: boolean
  message?: string
}

const SEVERITY_LABELS: Record<string, { label: string; color: string }> = {
  no_access:                  { label: 'No access',         color: 'bg-red-100 text-red-700' },
  sign_up_block:              { label: 'Block signups',     color: 'bg-orange-100 text-orange-700' },
  sign_up_requires_approval:  { label: 'Require approval',  color: 'bg-yellow-100 text-yellow-700' },
}

export default function IpBlocksTab() {
  const [blocks, setBlocks] = useState<IpBlock[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({
    ip: '',
    severity: 'sign_up_block' as IpBlock['severity'],
    comment: '',
    expires_in: '',
  })
  const [submitting, setSubmitting] = useState(false)
  const [deleteLoading, setDeleteLoading] = useState<string | null>(null)
  const [cursorHistory, setCursorHistory] = useState<string[]>([])
  const [nextMaxId, setNextMaxId] = useState<string | null>(null)
  const [showBulk, setShowBulk] = useState(false)
  const [bulkText, setBulkText] = useState('')
  const [bulkSeverity, setBulkSeverity] = useState<IpBlock['severity']>('sign_up_block')
  const [bulkComment, setBulkComment] = useState('')
  const [bulkExpiresIn, setBulkExpiresIn] = useState('')
  const [bulkSubmitting, setBulkSubmitting] = useState(false)
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number; rateLimitedUntil?: Date } | null>(null)
  const [bulkResults, setBulkResults] = useState<BulkResult[] | null>(null)

  const fetchBlocks = async (maxId?: string) => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ limit: '20' })
      if (maxId) params.set('max_id', maxId)
      const res = await apiFetch(`/api/admin/ip_blocks?${params}`)
      if (!res.ok) throw new Error(await parseApiError(res))
      const { data, nextMaxId: next } = await res.json()
      setBlocks(data)
      setNextMaxId(next ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load IP blocks')
    } finally {
      setLoading(false)
    }
  }

  const goNext = () => {
    if (!nextMaxId) return
    setCursorHistory((h) => [...h, nextMaxId])
    fetchBlocks(nextMaxId)
  }

  const goPrev = () => {
    const newHistory = cursorHistory.slice(0, -1)
    setCursorHistory(newHistory)
    fetchBlocks(newHistory[newHistory.length - 1])
  }

  const goFirst = () => {
    setCursorHistory([])
    fetchBlocks()
  }

  useEffect(() => { fetchBlocks() }, [])

  // A bulk add can pause for minutes waiting out a Mastodon rate-limit reset;
  // closing/reloading the tab mid-wait silently drops every IP still queued.
  useEffect(() => {
    if (!bulkSubmitting) return
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [bulkSubmitting])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!form.ip.trim()) return
    setSubmitting(true)
    try {
      const body: Record<string, string> = {
        ip: form.ip.trim(),
        severity: form.severity,
      }
      if (form.comment) body.comment = form.comment
      if (form.expires_in) body.expires_in = form.expires_in
      const res = await apiFetch('/api/admin/ip_blocks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
      setForm({ ip: '', severity: 'sign_up_block', comment: '', expires_in: '' })
      setShowForm(false)
      setCursorHistory([])
      await fetchBlocks()
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to add IP block'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleBulkSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const ips = bulkText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (ips.length === 0) return
    setBulkSubmitting(true)
    setBulkResults(null)
    setBulkProgress({ done: 0, total: ips.length })
    const results: BulkResult[] = []
    for (let i = 0; i < ips.length; i++) {
      const ip = ips[i]
      try {
        const body: Record<string, string> = { ip, severity: bulkSeverity }
        if (bulkComment) body.comment = bulkComment
        if (bulkExpiresIn) body.expires_in = bulkExpiresIn
        const res = await apiFetch('/api/admin/ip_blocks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (res.status === 429) {
          const body2 = await res.json().catch(() => ({}))
          const resetTime = body2.reset ? new Date(body2.reset).getTime() : Date.now() + 60_000
          const delay = Math.max(resetTime - Date.now(), 1000)
          setBulkProgress({ done: i, total: ips.length, rateLimitedUntil: new Date(resetTime) })
          await new Promise((r) => setTimeout(r, delay))
          i--
          continue
        }
        if (!res.ok) {
          results.push({ ip, ok: false, message: await parseApiError(res) })
        } else {
          results.push({ ip, ok: true })
        }
      } catch (err) {
        results.push({ ip, ok: false, message: err instanceof Error ? err.message : 'Error' })
      }
      setBulkProgress({ done: i + 1, total: ips.length })
    }
    setBulkResults(results)
    setBulkSubmitting(false)
    setBulkText('')
    setCursorHistory([])
    await fetchBlocks()
  }

  const deleteBlock = async (id: string, ip: string) => {
    if (!confirm(`Remove block for ${ip}?`)) return
    setDeleteLoading(id)
    try {
      const res = await apiFetch(`/api/admin/ip_blocks/${id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await parseApiError(res))
      await fetchBlocks(cursorHistory[cursorHistory.length - 1])
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to delete IP block'))
    } finally {
      setDeleteLoading(null)
    }
  }

  const pageStart = cursorHistory.length * 20 + 1
  const pageEnd = cursorHistory.length * 20 + blocks.length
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
        {blocks.length > 0 ? `${pageStart}–${pageEnd}` : `Page ${cursorHistory.length + 1}`}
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
        <h2 className="text-xl font-bold text-gray-900">IP Blocks</h2>
        <div className="flex gap-2">

          <button
            onClick={() => setShowForm(!showForm)}
            className="px-3 py-1.5 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700"
          >
            {showForm ? 'Cancel' : '+ Block IP'}
          </button>
        </div>
      </div>

      {/* Bulk add */}
      <div className="mb-4">
        <button
          onClick={() => { setShowBulk(!showBulk); setBulkResults(null) }}
          className="text-sm text-indigo-600 hover:text-indigo-800"
        >
          {showBulk ? '− Hide bulk add' : '+ Bulk add IPs'}
        </button>
        {showBulk && (
          <form onSubmit={handleBulkSubmit} className="bg-white border border-gray-200 rounded-xl p-4 mt-2 space-y-3">
            <div className="flex items-baseline justify-between">
              <label className="block text-xs text-gray-600">
                One IP or CIDR per line (or comma-separated)
              </label>
              {(() => {
                const count = bulkText.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean).length
                return count > 0 ? (
                  <span className={`text-xs font-medium ${count > 300 ? 'text-amber-600' : 'text-gray-400'}`}>
                    {count} entr{count !== 1 ? 'ies' : 'y'}
                  </span>
                ) : null
              })()}
            </div>
            <textarea
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              rows={6}
              placeholder={'192.0.2.0/24\n10.0.0.1'}
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-gray-600 mb-1">Severity (applied to all)</label>
                <select
                  value={bulkSeverity}
                  onChange={(e) => setBulkSeverity(e.target.value as IpBlock['severity'])}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="sign_up_requires_approval">Require approval</option>
                  <option value="sign_up_block">Block signups</option>
                  <option value="no_access">No access</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-gray-600 mb-1">Expires in (seconds, optional)</label>
                <input
                  type="number"
                  min="0"
                  value={bulkExpiresIn}
                  onChange={(e) => setBulkExpiresIn(e.target.value)}
                  placeholder="e.g. 86400"
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs text-gray-600 mb-1">Comment (optional, applied to all)</label>
                <input
                  type="text"
                  value={bulkComment}
                  onChange={(e) => setBulkComment(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>
            <p className="text-xs text-gray-400">
              Each IP is submitted as a separate API request. Mastodon's default rate limit is
              300 requests per 5 minutes per token — larger batches will automatically pause and retry
              when limited, but only if you stay on this page.
            </p>
            <div className="flex items-center gap-3">
              <button
                type="submit"
                disabled={bulkSubmitting || !bulkText.trim()}
                className="px-4 py-2 bg-red-600 text-white text-sm rounded-lg hover:bg-red-700 disabled:opacity-50"
              >
                {bulkSubmitting
                  ? bulkProgress?.rateLimitedUntil
                    ? `Rate limited — retrying at ${bulkProgress.rateLimitedUntil.toLocaleTimeString()}`
                    : `Blocking… ${bulkProgress?.done}/${bulkProgress?.total}`
                  : 'Block All'}
              </button>
              {bulkSubmitting && (
                <span className="text-xs text-amber-600 font-medium">
                  Keep this tab open until it finishes
                </span>
              )}
              {bulkResults && (
                <span className="text-xs text-gray-500">
                  {bulkResults.filter((r) => r.ok).length} succeeded,{' '}
                  {bulkResults.filter((r) => !r.ok).length} failed
                </span>
              )}
            </div>
            {bulkResults && bulkResults.some((r) => !r.ok) && (
              <div className="space-y-1">
                {bulkResults.filter((r) => !r.ok).map((r) => (
                  <div key={r.ip} className="text-xs text-red-600 font-mono">
                    {r.ip}: {r.message}
                  </div>
                ))}
              </div>
            )}
          </form>
        )}
      </div>

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="bg-white border border-indigo-200 rounded-xl p-4 mb-4 space-y-3"
        >
          <h3 className="font-semibold text-gray-900 text-sm">Block an IP / CIDR range</h3>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="block text-xs text-gray-600 mb-1">IP / CIDR *</label>
              <input
                type="text"
                required
                value={form.ip}
                onChange={(e) => setForm({ ...form, ip: e.target.value })}
                placeholder="192.0.2.0/24"
                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-600 mb-1">Severity</label>
              <select
                value={form.severity}
                onChange={(e) => setForm({ ...form, severity: e.target.value as IpBlock['severity'] })}
                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="sign_up_requires_approval">Require approval</option>
                <option value="sign_up_block">Block signups</option>
                <option value="no_access">No access</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-600 mb-1">Expires in (seconds, optional)</label>
              <input
                type="number"
                min="0"
                value={form.expires_in}
                onChange={(e) => setForm({ ...form, expires_in: e.target.value })}
                placeholder="e.g. 86400"
                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-xs text-gray-600 mb-1">Comment</label>
              <input
                type="text"
                value={form.comment}
                onChange={(e) => setForm({ ...form, comment: e.target.value })}
                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 bg-red-600 text-white text-sm rounded-lg hover:bg-red-700 disabled:opacity-50"
          >
            {submitting ? 'Blocking...' : 'Block IP'}
          </button>
        </form>
      )}

      {paginationBar && <div className="mb-4">{paginationBar}</div>}

      {loading && <div className="text-center py-12 text-gray-400">Loading IP blocks...</div>}
      {error && <ApiErrorMessage error={error} />}

      {!loading && !error && blocks.length === 0 && (
        <div className="text-center py-12 text-gray-400">No IP blocks configured</div>
      )}

      {!loading && blocks.length > 0 && (
        <div className="space-y-2">
          {blocks.map((block) => {
            const sev = SEVERITY_LABELS[block.severity] ?? SEVERITY_LABELS.sign_up_block
            return (
              <div
                key={block.id}
                className="bg-white border border-gray-200 rounded-xl px-4 py-3 flex items-center gap-4"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-semibold text-sm text-gray-900">{block.ip}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${sev.color}`}>{sev.label}</span>
                    {block.expires_at && (
                      <span className="text-xs text-gray-400">
                        expires {formatDate(new Date(block.expires_at))}
                      </span>
                    )}
                  </div>
                  {block.comment && (
                    <p className="text-xs text-gray-400 mt-0.5">{block.comment}</p>
                  )}
                </div>
                <span className="text-xs text-gray-400 shrink-0">
                  {formatDate(new Date(block.created_at))}
                </span>
                <button
                  onClick={() => deleteBlock(block.id, block.ip)}
                  disabled={deleteLoading === block.id}
                  className="px-2.5 py-1 bg-red-50 text-red-700 text-xs rounded-lg hover:bg-red-100 disabled:opacity-50 shrink-0"
                >
                  Remove
                </button>
              </div>
            )
          })}
        </div>
      )}

      {paginationBar && <div className="mt-4">{paginationBar}</div>}
    </div>
  )
}
