import { useEffect, useState, FormEvent } from 'react'
import { apiFetch, parseApiError, friendlyApiError } from '../lib/api.ts'
import { formatDate } from '../lib/formatDate.ts'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'

interface EmailDomainBlock {
  id: string
  domain: string
  created_at: string
  history: { day: string; accounts: string; uses: string }[]
}

interface BulkResult {
  domain: string
  ok: boolean
  message?: string
}

export default function EmailDomainBlocksTab() {
  const [blocks, setBlocks] = useState<EmailDomainBlock[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [domain, setDomain] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [deleteLoading, setDeleteLoading] = useState<string | null>(null)
  const [cursorHistory, setCursorHistory] = useState<string[]>([])
  const [nextMaxId, setNextMaxId] = useState<string | null>(null)
  const [showBulk, setShowBulk] = useState(false)
  const [bulkText, setBulkText] = useState('')
  const [bulkSubmitting, setBulkSubmitting] = useState(false)
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number; rateLimitedUntil?: Date } | null>(null)
  const [bulkResults, setBulkResults] = useState<BulkResult[] | null>(null)

  const fetchBlocks = async (maxId?: string) => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ limit: '20' })
      if (maxId) params.set('max_id', maxId)
      const res = await apiFetch(`/api/admin/email_domain_blocks?${params}`)
      if (!res.ok) throw new Error(await parseApiError(res))
      const { data, nextMaxId: next } = await res.json()
      setBlocks(data)
      setNextMaxId(next ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load email domain blocks')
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

  useEffect(() => {
    fetchBlocks()
  }, [])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = domain.trim()
    if (!trimmed) return
    setSubmitting(true)
    try {
      const res = await apiFetch('/api/admin/email_domain_blocks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain: trimmed }),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
      setDomain('')
      setCursorHistory([])
      await fetchBlocks()
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to block email domain'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleBulkSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const domains = bulkText
      .split(/[\n,]+/)
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean)
    if (domains.length === 0) return
    setBulkSubmitting(true)
    setBulkResults(null)
    setBulkProgress({ done: 0, total: domains.length })
    const results: BulkResult[] = []
    for (let i = 0; i < domains.length; i++) {
      const d = domains[i]
      try {
        const res = await apiFetch('/api/admin/email_domain_blocks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ domain: d }),
        })
        if (res.status === 429) {
          const body = await res.json().catch(() => ({}))
          const resetTime = body.reset ? new Date(body.reset).getTime() : Date.now() + 60_000
          const delay = Math.max(resetTime - Date.now(), 1000)
          setBulkProgress({ done: i, total: domains.length, rateLimitedUntil: new Date(resetTime) })
          await new Promise((r) => setTimeout(r, delay))
          i-- // retry this domain
          continue
        }
        if (!res.ok) {
          const msg = await parseApiError(res)
          results.push({ domain: d, ok: false, message: msg })
        } else {
          results.push({ domain: d, ok: true })
        }
      } catch (err) {
        results.push({ domain: d, ok: false, message: err instanceof Error ? err.message : 'Error' })
      }
      setBulkProgress({ done: i + 1, total: domains.length })
    }
    setBulkResults(results)
    setBulkSubmitting(false)
    setBulkText('')
    setCursorHistory([])
    await fetchBlocks()
  }

  const deleteBlock = async (id: string, domain: string) => {
    if (!confirm(`Remove email domain block for ${domain}?`)) return
    setDeleteLoading(id)
    try {
      const res = await apiFetch(`/api/admin/email_domain_blocks/${id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await parseApiError(res))
      await fetchBlocks(cursorHistory[cursorHistory.length - 1])
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to delete block'))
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
        <h2 className="text-xl font-bold text-gray-900">Email Domain Blocks</h2>

      </div>

      {/* Add form */}
      <form onSubmit={handleSubmit} className="bg-white border border-gray-200 rounded-xl p-4 mb-4 flex gap-3 items-end">
        <div className="flex-1">
          <label className="block text-xs text-gray-600 mb-1">Block registrations from email domain</label>
          <input
            type="text"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="spam.example.com"
            className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
        <button
          type="submit"
          disabled={submitting || !domain.trim()}
          className="px-4 py-2 bg-red-600 text-white text-sm rounded-lg hover:bg-red-700 disabled:opacity-50 whitespace-nowrap"
        >
          {submitting ? 'Blocking...' : 'Block Email Domain'}
        </button>
      </form>

      {/* Bulk add */}
      <div className="mb-4">
        <button
          onClick={() => { setShowBulk(!showBulk); setBulkResults(null) }}
          className="text-sm text-indigo-600 hover:text-indigo-800"
        >
          {showBulk ? '− Hide bulk add' : '+ Bulk add domains'}
        </button>
        {showBulk && (
          <form onSubmit={handleBulkSubmit} className="bg-white border border-gray-200 rounded-xl p-4 mt-2 space-y-3">
            <div className="flex items-baseline justify-between">
              <label className="block text-xs text-gray-600">
                One domain per line (or comma-separated)
              </label>
              {(() => {
                const count = bulkText.split(/[\n,]+/).map(d => d.trim()).filter(Boolean).length
                return count > 0 ? (
                  <span className={`text-xs font-medium ${count > 300 ? 'text-amber-600' : 'text-gray-400'}`}>
                    {count} domain{count !== 1 ? 's' : ''}
                  </span>
                ) : null
              })()}
            </div>
            <textarea
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              rows={6}
              placeholder={'spam.example.com\nbad.example.org'}
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <p className="text-xs text-gray-400">
              Each domain is submitted as a separate API request. Mastodon's default rate limit is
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
                  <div key={r.domain} className="text-xs text-red-600 font-mono">
                    {r.domain}: {r.message}
                  </div>
                ))}
              </div>
            )}
          </form>
        )}
      </div>

      {paginationBar && <div className="mb-4">{paginationBar}</div>}

      {loading && (
        <div className="text-center py-12 text-gray-400">Loading email domain blocks...</div>
      )}
      {error && <ApiErrorMessage error={error} />}

      {!loading && !error && blocks.length === 0 && (
        <div className="text-center py-12 text-gray-400">No email domain blocks configured</div>
      )}

      {!loading && blocks.length > 0 && (
        <div className="space-y-2">
          {blocks.map((block) => {
            const totalUses = block.history.reduce((sum, h) => sum + parseInt(h.uses, 10), 0)
            const totalAccounts = block.history.reduce((sum, h) => sum + parseInt(h.accounts, 10), 0)
            return (
              <div
                key={block.id}
                className="bg-white border border-gray-200 rounded-xl px-4 py-3 flex items-center gap-4"
              >
                <div className="flex-1 min-w-0">
                  <span className="font-mono font-semibold text-sm text-gray-900">
                    {block.domain}
                  </span>
                  {(totalUses > 0 || totalAccounts > 0) && (
                    <span className="text-xs text-gray-400 ml-3">
                      {totalUses} sign-up attempt{totalUses !== 1 ? 's' : ''}
                      {totalAccounts > 0 && `, ${totalAccounts} account${totalAccounts !== 1 ? 's' : ''}`}
                      {' '}(last 7 days)
                    </span>
                  )}
                </div>
                <span className="text-xs text-gray-400 shrink-0">
                  {formatDate(new Date(block.created_at))}
                </span>
                <button
                  onClick={() => deleteBlock(block.id, block.domain)}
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
