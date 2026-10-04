import { useEffect, useState, FormEvent } from 'react'
import { apiFetch, parseApiError, friendlyApiError } from '../lib/api.ts'
import { formatDate } from '../lib/formatDate.ts'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'

interface DomainBlock {
  id: string
  domain: string
  created_at: string
  severity: 'silence' | 'suspend' | 'noop'
  reject_media: boolean
  reject_reports: boolean
  private_comment: string | null
  public_comment: string | null
  obfuscate: boolean
}

interface DomainAllow {
  id: string
  domain: string
  created_at: string
}

const SEVERITY_LABELS: Record<string, { label: string; color: string }> = {
  suspend: { label: 'Suspended', color: 'bg-red-100 text-red-700' },
  silence: { label: 'Silenced', color: 'bg-orange-100 text-orange-700' },
  noop: { label: 'No action', color: 'bg-gray-100 text-gray-600' },
}

type SubTab = 'blocks' | 'allows'

function DomainBlocksSection() {
  const [blocks, setBlocks] = useState<DomainBlock[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [search, setSearch] = useState('')
  const [severityFilter, setSeverityFilter] = useState<string | null>(null)
  const [form, setForm] = useState({
    domain: '',
    severity: 'silence' as 'silence' | 'suspend' | 'noop',
    reject_media: false,
    reject_reports: false,
    private_comment: '',
    public_comment: '',
    obfuscate: false,
  })
  const [submitting, setSubmitting] = useState(false)
  const [deleteLoading, setDeleteLoading] = useState<string | null>(null)
  const [cursorHistory, setCursorHistory] = useState<string[]>([])
  const [nextMaxId, setNextMaxId] = useState<string | null>(null)

  const fetchBlocks = async (maxId?: string) => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ limit: '200' })
      if (maxId) params.set('max_id', maxId)
      const res = await apiFetch(`/api/admin/domain_blocks?${params}`)
      if (!res.ok) throw new Error(await parseApiError(res))
      const { data, nextMaxId: next } = await res.json()
      setBlocks(data)
      setNextMaxId(next ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load domain blocks')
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

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!form.domain.trim()) return
    setSubmitting(true)
    try {
      const res = await apiFetch('/api/admin/domain_blocks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: form.domain.trim(),
          severity: form.severity,
          reject_media: form.reject_media,
          reject_reports: form.reject_reports,
          private_comment: form.private_comment || undefined,
          public_comment: form.public_comment || undefined,
          obfuscate: form.obfuscate,
        }),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
      setForm({ domain: '', severity: 'silence', reject_media: false, reject_reports: false, private_comment: '', public_comment: '', obfuscate: false })
      setShowForm(false)
      setCursorHistory([])
      await fetchBlocks()
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to add domain block'))
    } finally {
      setSubmitting(false)
    }
  }

  const deleteBlock = async (id: string, domain: string) => {
    if (!confirm(`Remove block for ${domain}?`)) return
    setDeleteLoading(id)
    try {
      const res = await apiFetch(`/api/admin/domain_blocks/${id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await parseApiError(res))
      await fetchBlocks(cursorHistory[cursorHistory.length - 1])
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to delete block'))
    } finally {
      setDeleteLoading(null)
    }
  }

  const filteredBlocks = blocks.filter((b) => {
    if (severityFilter && b.severity !== severityFilter) return false
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      return b.domain.toLowerCase().includes(q) ||
        (b.public_comment ?? '').toLowerCase().includes(q) ||
        (b.private_comment ?? '').toLowerCase().includes(q)
    }
    return true
  })

  const pageStart = cursorHistory.length * 200 + 1
  const pageEnd = cursorHistory.length * 200 + blocks.length
  const paginationBar = !loading && (cursorHistory.length > 0 || nextMaxId) ? (
    <div className="flex items-center justify-between">
      <div className="flex gap-2">
        {cursorHistory.length > 0 && (
          <button onClick={goFirst} className="px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50">« First</button>
        )}
        <button onClick={goPrev} disabled={cursorHistory.length === 0} className="px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed">← Previous</button>
      </div>
      <span className="text-xs text-gray-400">{blocks.length > 0 ? `${pageStart}–${pageEnd}` : `Page ${cursorHistory.length + 1}`}</span>
      <button onClick={goNext} disabled={!nextMaxId} className="px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed">Next →</button>
    </div>
  ) : null

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-xl font-bold text-gray-900">Domain Blocks</h2>
        <div className="flex gap-2">

          <button onClick={() => setShowForm(!showForm)} className="px-3 py-1.5 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700">
            {showForm ? 'Cancel' : '+ Block Domain'}
          </button>
        </div>
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="bg-white border border-indigo-200 rounded-xl p-4 mb-4 space-y-3">
          <h3 className="font-semibold text-gray-900 text-sm">Block a Domain</h3>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="block text-xs text-gray-600 mb-1">Domain *</label>
              <input type="text" required value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })} placeholder="example.com" className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <div>
              <label className="block text-xs text-gray-600 mb-1">Severity</label>
              <select value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value as 'silence' | 'suspend' | 'noop' })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
                <option value="silence">Silence</option>
                <option value="suspend">Suspend</option>
                <option value="noop">No action</option>
              </select>
            </div>
            <div className="flex flex-col gap-2 justify-center">
              <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
                <input type="checkbox" checked={form.reject_media} onChange={(e) => setForm({ ...form, reject_media: e.target.checked })} />
                Reject media
              </label>
              <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
                <input type="checkbox" checked={form.reject_reports} onChange={(e) => setForm({ ...form, reject_reports: e.target.checked })} />
                Reject reports
              </label>
              <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
                <input type="checkbox" checked={form.obfuscate} onChange={(e) => setForm({ ...form, obfuscate: e.target.checked })} />
                Obfuscate domain
              </label>
            </div>
            <div>
              <label className="block text-xs text-gray-600 mb-1">Private comment</label>
              <input type="text" value={form.private_comment} onChange={(e) => setForm({ ...form, private_comment: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <div>
              <label className="block text-xs text-gray-600 mb-1">Public comment</label>
              <input type="text" value={form.public_comment} onChange={(e) => setForm({ ...form, public_comment: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
          </div>
          <button type="submit" disabled={submitting} className="px-4 py-2 bg-red-600 text-white text-sm rounded-lg hover:bg-red-700 disabled:opacity-50">
            {submitting ? 'Blocking...' : 'Block Domain'}
          </button>
        </form>
      )}

      <div className="mb-2">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter domains..."
          className="px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 min-w-[180px]"
        />
        <p className="text-xs text-gray-400 mt-1">Filters items on this page only.</p>
      </div>
      <div className="flex flex-wrap gap-2 mb-4">
        {[null, 'suspend', 'silence', 'noop'].map((sev) => {
          const label = sev ? SEVERITY_LABELS[sev].label : 'All'
          const active = severityFilter === sev
          return (
            <button key={sev ?? 'all'} onClick={() => setSeverityFilter(sev)} className={`px-3 py-1 text-xs rounded-full border transition-colors ${active ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-600 border-gray-200 hover:border-indigo-400'}`}>
              {label}
            </button>
          )
        })}
      </div>

      {loading && <div className="text-center py-12 text-gray-400">Loading domain blocks...</div>}
      {error && <ApiErrorMessage error={error} />}

      {paginationBar && <div className="mb-4">{paginationBar}</div>}

      {!loading && !error && filteredBlocks.length === 0 && (
        <div className="text-center py-12 text-gray-400">
          {search || severityFilter ? 'No matching domain blocks' : 'No domain blocks configured'}
        </div>
      )}

      {!loading && filteredBlocks.length > 0 && (
        <div className="space-y-2">
          {filteredBlocks.map((block) => {
            const sev = SEVERITY_LABELS[block.severity] ?? SEVERITY_LABELS.noop
            return (
              <div key={block.id} className="bg-white border border-gray-200 rounded-xl px-4 py-3 flex items-center gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-semibold text-sm text-gray-900">{block.domain}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${sev.color}`}>{sev.label}</span>
                    {block.reject_media && <span className="bg-gray-100 text-gray-600 text-xs px-2 py-0.5 rounded-full">No media</span>}
                    {block.reject_reports && <span className="bg-gray-100 text-gray-600 text-xs px-2 py-0.5 rounded-full">No reports</span>}
                    {block.obfuscate && <span className="bg-gray-100 text-gray-600 text-xs px-2 py-0.5 rounded-full">Obfuscated</span>}
                  </div>
                  {block.public_comment && <p className="text-xs text-gray-400 mt-0.5"><span className="text-gray-500">Public:</span> {block.public_comment}</p>}
                  {block.private_comment && <p className="text-xs text-gray-400 mt-0.5"><span className="text-gray-500">Private:</span> {block.private_comment}</p>}
                </div>
                <span className="text-xs text-gray-400 shrink-0">{formatDate(new Date(block.created_at))}</span>
                <button onClick={() => deleteBlock(block.id, block.domain)} disabled={deleteLoading === block.id} className="px-2.5 py-1 bg-red-50 text-red-700 text-xs rounded-lg hover:bg-red-100 disabled:opacity-50 shrink-0">
                  {block.severity === 'suspend' ? 'Unsuspend' : block.severity === 'silence' ? 'Unsilence' : 'Remove'}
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

function DomainAllowsSection() {
  const [allows, setAllows] = useState<DomainAllow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [newDomain, setNewDomain] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [deleteLoading, setDeleteLoading] = useState<string | null>(null)
  const [search, setSearch] = useState('')

  const fetchAllows = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiFetch('/api/admin/domain_allows')
      if (!res.ok) throw new Error(await parseApiError(res))
      const data = await res.json()
      setAllows(Array.isArray(data) ? data : data.data ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load domain allows')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { fetchAllows() }, [])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!newDomain.trim()) return
    setSubmitting(true)
    try {
      const res = await apiFetch('/api/admin/domain_allows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain: newDomain.trim() }),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
      setNewDomain('')
      setShowForm(false)
      await fetchAllows()
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to allow domain'))
    } finally {
      setSubmitting(false)
    }
  }

  const deleteAllow = async (id: string, domain: string) => {
    if (!confirm(`Remove allow for ${domain}?`)) return
    setDeleteLoading(id)
    try {
      const res = await apiFetch(`/api/admin/domain_allows/${id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await parseApiError(res))
      await fetchAllows()
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to remove allow'))
    } finally {
      setDeleteLoading(null)
    }
  }

  const filteredAllows = allows.filter((a) =>
    !search.trim() || a.domain.toLowerCase().includes(search.trim().toLowerCase())
  )

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-xl font-bold text-gray-900">Domain Allows</h2>
        <div className="flex gap-2">

          <button onClick={() => setShowForm(!showForm)} className="px-3 py-1.5 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700">
            {showForm ? 'Cancel' : '+ Allow Domain'}
          </button>
        </div>
      </div>

      <p className="text-xs text-gray-500 mb-4">
        Explicitly allowed domains for instances running in allowlist federation mode. Only affects servers with federation set to allowlist mode.
      </p>

      {showForm && (
        <form onSubmit={handleSubmit} className="bg-white border border-indigo-200 rounded-xl p-4 mb-4 space-y-3">
          <h3 className="font-semibold text-gray-900 text-sm">Allow a Domain</h3>
          <div>
            <label className="block text-xs text-gray-600 mb-1">Domain *</label>
            <input type="text" required value={newDomain} onChange={(e) => setNewDomain(e.target.value)} placeholder="example.com" className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
          <button type="submit" disabled={submitting} className="px-4 py-2 bg-green-600 text-white text-sm rounded-lg hover:bg-green-700 disabled:opacity-50">
            {submitting ? 'Allowing...' : 'Allow Domain'}
          </button>
        </form>
      )}

      <div className="mb-4">
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter domains..." className="px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 min-w-[180px]" />
      </div>

      {loading && <div className="text-center py-12 text-gray-400">Loading domain allows...</div>}
      {error && <ApiErrorMessage error={error} />}

      {!loading && !error && filteredAllows.length === 0 && (
        <div className="text-center py-12 text-gray-400">
          {search ? 'No matching domains' : 'No domain allows configured'}
        </div>
      )}

      {!loading && filteredAllows.length > 0 && (
        <div className="space-y-2">
          {filteredAllows.map((allow) => (
            <div key={allow.id} className="bg-white border border-gray-200 rounded-xl px-4 py-3 flex items-center gap-4">
              <div className="flex-1 min-w-0">
                <span className="font-mono font-semibold text-sm text-gray-900">{allow.domain}</span>
              </div>
              <span className="text-xs text-gray-400 shrink-0">{formatDate(new Date(allow.created_at))}</span>
              <button onClick={() => deleteAllow(allow.id, allow.domain)} disabled={deleteLoading === allow.id} className="px-2.5 py-1 bg-red-50 text-red-700 text-xs rounded-lg hover:bg-red-100 disabled:opacity-50 shrink-0">
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function FederationTab() {
  const [subTab, setSubTab] = useState<SubTab>('blocks')

  return (
    <div>
      <div className="flex gap-1 mb-6 bg-gray-100 rounded-xl p-1 w-fit">
        {(['blocks', 'allows'] as SubTab[]).map((t) => (
          <button
            key={t}
            onClick={() => setSubTab(t)}
            className={`px-4 py-1.5 text-sm rounded-lg font-medium transition-colors ${subTab === t ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-500 hover:text-gray-700'}`}
          >
            {t === 'blocks' ? 'Domain Blocks' : 'Domain Allows'}
          </button>
        ))}
      </div>
      {subTab === 'blocks' && <DomainBlocksSection />}
      {subTab === 'allows' && <DomainAllowsSection />}
    </div>
  )
}
