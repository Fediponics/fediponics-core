import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api.ts'
import { formatDateTime } from '../lib/formatDate.ts'

interface CacheStats {
  total: number
  hits: number
  misses: number
  oldest_at: number | null
  newest_at: number | null
  hit_ttl_days: number
  miss_ttl_days: number
  max_rows: number
}

function formatDate(ts: number | null): string {
  if (!ts) return '—'
  return formatDateTime(new Date(ts * 1000))
}

export default function DomainRdapCacheTab() {
  const [stats, setStats] = useState<CacheStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [purgingAll, setPurgingAll] = useState(false)
  const [purgingMisses, setPurgingMisses] = useState(false)

  const fetchStats = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiFetch('/api/app/domain-rdap-cache')
      if (!res.ok) throw new Error('Failed to load cache stats')
      setStats(await res.json() as CacheStats)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void fetchStats() }, [])

  const purgeAll = async () => {
    if (!confirm('Delete all RDAP cache entries? The next scan will re-query rdap.org for every non-top-domain account.')) return
    setPurgingAll(true)
    try {
      await apiFetch('/api/app/domain-rdap-cache/purge', { method: 'POST' })
      await fetchStats()
    } finally {
      setPurgingAll(false)
    }
  }

  const purgeMisses = async () => {
    setPurgingMisses(true)
    try {
      await apiFetch('/api/app/domain-rdap-cache/purge-misses', { method: 'POST' })
      await fetchStats()
    } finally {
      setPurgingMisses(false)
    }
  }

  if (loading) return <div className="text-sm text-gray-400">Loading…</div>
  if (error) return <div className="text-sm text-red-500">{error}</div>

  return (
    <div className="max-w-lg space-y-6">
      <div>
        <h2 className="text-base font-semibold text-gray-900">Domain RDAP Cache</h2>
        <p className="mt-1 text-sm text-gray-500">
          Registration data (age, registrar, status, DNSSEC) for email-domain RDAP lookups. Shared across all instances.
          Subdomains map to the registered domain, so multiple subdomains share one entry.
        </p>
      </div>

      <div className="rounded-xl border border-gray-200 divide-y divide-gray-100">
        <div className="px-4 py-3 flex items-center justify-between">
          <span className="text-sm text-gray-600">Total entries</span>
          <span className="text-sm font-medium text-gray-900">{stats?.total ?? 0} <span className="text-gray-400 font-normal">/ {stats?.max_rows ?? 0} max</span></span>
        </div>
        <div className="px-4 py-3 flex items-center justify-between">
          <span className="text-sm text-gray-600">Hits <span className="text-gray-400 font-normal">(registration data found)</span></span>
          <span className="text-sm font-medium text-green-700 tabular-nums">{stats?.hits ?? 0}</span>
        </div>
        <div className="px-4 py-3 flex items-center justify-between">
          <span className="text-sm text-gray-600">Misses <span className="text-gray-400 font-normal">(404 / unsupported TLD)</span></span>
          <span className="text-sm font-medium text-gray-500 tabular-nums">{stats?.misses ?? 0}</span>
        </div>
        <div className="px-4 py-3 flex items-center justify-between">
          <span className="text-sm text-gray-600">Oldest entry</span>
          <span className="text-sm text-gray-700">{formatDate(stats?.oldest_at ?? null)}</span>
        </div>
        <div className="px-4 py-3 flex items-center justify-between">
          <span className="text-sm text-gray-600">Newest entry</span>
          <span className="text-sm text-gray-700">{formatDate(stats?.newest_at ?? null)}</span>
        </div>
      </div>

      <div>
        <h3 className="text-sm font-semibold text-gray-700 mb-2">TTL <span className="text-xs font-normal text-gray-400">(hardcoded)</span></h3>
        <div className="rounded-xl border border-gray-200 divide-y divide-gray-100">
          <div className="px-4 py-3 flex items-center justify-between">
            <span className="text-sm text-gray-600">Hit TTL</span>
            <span className="text-sm text-gray-700">{stats?.hit_ttl_days ?? 0} days</span>
          </div>
          <div className="px-4 py-3 flex items-center justify-between">
            <span className="text-sm text-gray-600">Miss TTL</span>
            <span className="text-sm text-gray-700">{stats?.miss_ttl_days ?? 0} day</span>
          </div>
        </div>
        <p className="text-xs text-gray-500 mt-2">
          Domain registration data is effectively immutable, so hits get a long TTL. Misses (transient failures or unsupported TLDs) expire quickly so we retry.
        </p>
      </div>

      <div className="pt-4 border-t border-gray-100 space-y-3">
        <h3 className="text-sm font-semibold text-gray-700">Purge</h3>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={purgeMisses}
            disabled={purgingMisses || (stats?.misses ?? 0) === 0}
            className="px-4 py-1.5 rounded-lg border border-gray-300 text-gray-700 text-sm font-medium hover:bg-gray-50 disabled:opacity-40 transition-colors"
            title="Useful after a transient rdap.org outage — lets the next scan retry."
          >
            {purgingMisses ? 'Purging…' : `Purge ${stats?.misses ?? 0} miss entries`}
          </button>
          <button
            onClick={purgeAll}
            disabled={purgingAll || (stats?.total ?? 0) === 0}
            className="px-4 py-1.5 rounded-lg border border-red-300 text-red-600 text-sm font-medium hover:bg-red-50 disabled:opacity-40 transition-colors"
          >
            {purgingAll ? 'Purging…' : `Purge all ${stats?.total ?? 0} entries`}
          </button>
        </div>
      </div>
    </div>
  )
}
