import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api.ts'
import { formatDate as formatDateIntl } from '../lib/formatDate.ts'

interface CacheStats {
  count: number
  listed_count: number
  not_listed_count: number
  oldest_at: number | null
  ttl_days: number
  max_rows: number
}

function formatDate(ts: number | null): string {
  if (!ts) return '-'
  return formatDateIntl(new Date(ts * 1000))
}

export default function SfsCacheTab() {
  const [stats, setStats] = useState<CacheStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [ttlDays, setTtlDays] = useState('')
  const [maxRows, setMaxRows] = useState('')
  const [saving, setSaving] = useState(false)
  const [purging, setPurging] = useState(false)
  const [saveMsg, setSaveMsg] = useState('')

  const fetchStats = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiFetch('/api/app/sfs-cache')
      if (!res.ok) throw new Error('Failed to load cache stats')
      const data = await res.json() as CacheStats
      setStats(data)
      setTtlDays(String(data.ttl_days))
      setMaxRows(String(data.max_rows))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void fetchStats() }, [])

  const saveSettings = async () => {
    setSaving(true)
    setSaveMsg('')
    try {
      const res = await apiFetch('/api/app/sfs-cache/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl_days: Number(ttlDays), max_rows: Number(maxRows) }),
      })
      if (!res.ok) {
        const data = await res.json() as { error: string }
        throw new Error(data.error)
      }
      setSaveMsg('Saved')
      await fetchStats()
    } catch (e) {
      setSaveMsg(e instanceof Error ? e.message : 'Error saving')
    } finally {
      setSaving(false)
    }
  }

  const purgeCache = async () => {
    if (!confirm('Delete all StopForumSpam cache entries? The next scan will re-query the API for every account.')) return
    setPurging(true)
    try {
      await apiFetch('/api/app/sfs-cache/purge', { method: 'POST' })
      await fetchStats()
    } finally {
      setPurging(false)
    }
  }

  if (loading) return <div className="text-sm text-gray-400">Loading…</div>
  if (error) return <div className="text-sm text-red-500">{error}</div>

  const totalRows = stats?.count ?? 0

  return (
    <div className="max-w-lg space-y-6">
      <div>
        <h2 className="text-base font-semibold text-gray-900">StopForumSpam Cache</h2>
        <p className="mt-1 text-sm text-gray-500">
          Results are cached per email address to avoid redundant lookups against StopForumSpam's free API across scans,
          which is limited to 20,000 queries/day. Shared across all connected instances.
        </p>
      </div>

      {/* Stats */}
      <div className="rounded-xl border border-gray-200 divide-y divide-gray-100">
        <div className="px-4 py-3 flex items-center justify-between">
          <span className="text-sm text-gray-600">Total entries</span>
          <span className="text-sm font-medium text-gray-900">{totalRows} <span className="text-gray-400 font-normal">/ {stats?.max_rows ?? 0} max</span></span>
        </div>
        <div className="px-4 py-3 flex items-center justify-between">
          <span className="text-sm text-gray-600">Listed <span className="text-gray-400 font-normal">(appears in database)</span></span>
          <span className="text-sm font-medium text-red-700 tabular-nums">{stats?.listed_count ?? 0}</span>
        </div>
        <div className="px-4 py-3 flex items-center justify-between">
          <span className="text-sm text-gray-600">Not listed</span>
          <span className="text-sm font-medium text-gray-500 tabular-nums">{stats?.not_listed_count ?? 0}</span>
        </div>
        <div className="px-4 py-3 flex items-center justify-between">
          <span className="text-sm text-gray-600">Oldest entry</span>
          <span className="text-sm text-gray-700">{formatDate(stats?.oldest_at ?? null)}</span>
        </div>
      </div>

      {/* Settings */}
      <div className="space-y-4">
        <h3 className="text-sm font-semibold text-gray-700">Cache settings</h3>
        <div className="space-y-3">
          <div>
            <label className="block text-sm text-gray-600 mb-1">
              TTL (days): entries unused longer than this are expired
            </label>
            <input
              type="number"
              min={1}
              max={365}
              value={ttlDays}
              onChange={e => setTtlDays(e.target.value)}
              className="w-32 border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
          <div>
            <label className="block text-sm text-gray-600 mb-1">
              Max rows: oldest unused entries are deleted when this is exceeded
            </label>
            <input
              type="number"
              min={100}
              max={50000}
              value={maxRows}
              onChange={e => setMaxRows(e.target.value)}
              className="w-32 border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={saveSettings}
            disabled={saving}
            className="px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 transition-colors"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
          {saveMsg && (
            <span className={`text-sm ${saveMsg === 'Saved' ? 'text-green-600' : 'text-red-500'}`}>{saveMsg}</span>
          )}
        </div>
      </div>

      {/* Purge */}
      <div className="pt-4 border-t border-gray-100">
        <h3 className="text-sm font-semibold text-gray-700 mb-1">Purge cache</h3>
        <p className="text-sm text-gray-500 mb-3">
          Clears all cached entries immediately. The next scan will re-query StopForumSpam for every account.
        </p>
        <button
          onClick={purgeCache}
          disabled={purging || totalRows === 0}
          className="px-4 py-1.5 rounded-lg border border-red-300 text-red-600 text-sm font-medium hover:bg-red-50 disabled:opacity-40 transition-colors"
        >
          {purging ? 'Purging…' : `Purge all ${totalRows} entries`}
        </button>
      </div>
    </div>
  )
}
