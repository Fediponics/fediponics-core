import { formatUnixDate } from '../lib/formatDate.ts'
import { useCacheStats } from '../lib/useCacheStats.ts'
import { CachePage, CacheSettingsForm, PurgeButton, StatList, StatRow } from './CacheAdmin.tsx'

interface CacheStats {
  email_count: number
  ip_count: number
  email_oldest_at: number | null
  ip_oldest_at: number | null
  ttl_days: number
  max_rows_per_type: number
  instances: { instance_url: string; count: number }[]
}

const ENDPOINT = '/api/app/ipqs-cache'

export default function IpqsCacheTab() {
  const { stats, loading, error, reload } = useCacheStats<CacheStats>(ENDPOINT)
  const totalRows = (stats?.email_count ?? 0) + (stats?.ip_count ?? 0)
  const maxRows = stats?.max_rows_per_type ?? 0

  return (
    <CachePage
      title="IPQualityScore Cache"
      description="Results are cached per email address and IP to avoid redundant API calls across scans. The cache is shared across all connected instances."
      loading={loading}
      error={error}
    >
      <StatList>
        <StatRow label="Email entries">
          <span className="text-sm font-medium text-gray-900">{stats?.email_count ?? 0} <span className="text-gray-400 font-normal">/ {maxRows} max</span></span>
        </StatRow>
        <StatRow label="IP entries">
          <span className="text-sm font-medium text-gray-900">{stats?.ip_count ?? 0} <span className="text-gray-400 font-normal">/ {maxRows} max</span></span>
        </StatRow>
        <StatRow label="Total cached">
          <span className="text-sm font-medium text-gray-900">{totalRows}</span>
        </StatRow>
        <StatRow label="Oldest email entry">
          <span className="text-sm text-gray-700">{formatUnixDate(stats?.email_oldest_at ?? null)}</span>
        </StatRow>
        <StatRow label="Oldest IP entry">
          <span className="text-sm text-gray-700">{formatUnixDate(stats?.ip_oldest_at ?? null)}</span>
        </StatRow>
        {(stats?.instances ?? []).length > 0 && (
          <div className="px-4 py-3">
            <p className="text-sm text-gray-600 mb-2">Entries by instance</p>
            <div className="space-y-1">
              {stats!.instances.map(({ instance_url, count }) => (
                <div key={instance_url} className="flex items-center justify-between text-sm">
                  <span className="text-gray-500 truncate">{instance_url === 'unknown' ? 'unknown' : new URL(instance_url).hostname}</span>
                  <span className="ml-4 text-gray-700 font-medium tabular-nums">{count}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </StatList>

      <CacheSettingsForm
        endpoint={ENDPOINT} ttlDays={stats?.ttl_days ?? 0} maxRows={maxRows}
        rowsKey="max_rows_per_type" rowsLabel="Max rows per type" onSaved={reload}
      />

      <div className="pt-4 border-t border-gray-100">
        <h3 className="text-sm font-semibold text-gray-700 mb-1">Purge cache</h3>
        <p className="text-sm text-gray-500 mb-3">
          Clears all cached entries immediately. The next scan will re-query the IPQS API for every account, consuming API quota.
        </p>
        <PurgeButton
          path={`${ENDPOINT}/purge`} count={totalRows} label={`Purge all ${totalRows} entries`} onDone={reload}
          confirmText="Delete all IPQS cache entries? The next scan will re-query the API for all accounts."
        />
      </div>
    </CachePage>
  )
}
