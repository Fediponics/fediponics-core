import { formatUnixDate } from '../lib/formatDate.ts'
import { useCacheStats } from '../lib/useCacheStats.ts'
import { CachePage, CacheSettingsForm, PurgeButton, StatList, StatRow } from './CacheAdmin.tsx'

interface CacheStats {
  count: number
  listed_count: number
  not_listed_count: number
  oldest_at: number | null
  ttl_days: number
  max_rows: number
}

const ENDPOINT = '/api/app/sfs-cache'

export default function SfsCacheTab() {
  const { stats, loading, error, reload } = useCacheStats<CacheStats>(ENDPOINT)
  const totalRows = stats?.count ?? 0

  return (
    <CachePage
      title="StopForumSpam Cache"
      description="Results are cached per email address to avoid redundant lookups against StopForumSpam's free API across scans, which is limited to 20,000 queries/day. Shared across all connected instances."
      loading={loading}
      error={error}
    >
      <StatList>
        <StatRow label="Total entries">
          <span className="text-sm font-medium text-gray-900">{totalRows} <span className="text-gray-400 font-normal">/ {stats?.max_rows ?? 0} max</span></span>
        </StatRow>
        <StatRow label="Listed" hint="appears in database">
          <span className="text-sm font-medium text-red-700 tabular-nums">{stats?.listed_count ?? 0}</span>
        </StatRow>
        <StatRow label="Not listed">
          <span className="text-sm font-medium text-gray-500 tabular-nums">{stats?.not_listed_count ?? 0}</span>
        </StatRow>
        <StatRow label="Oldest entry">
          <span className="text-sm text-gray-700">{formatUnixDate(stats?.oldest_at ?? null)}</span>
        </StatRow>
      </StatList>

      <CacheSettingsForm
        endpoint={ENDPOINT} ttlDays={stats?.ttl_days ?? 0} maxRows={stats?.max_rows ?? 0}
        rowsKey="max_rows" rowsLabel="Max rows" onSaved={reload}
      />

      <div className="pt-4 border-t border-gray-100">
        <h3 className="text-sm font-semibold text-gray-700 mb-1">Purge cache</h3>
        <p className="text-sm text-gray-500 mb-3">
          Clears all cached entries immediately. The next scan will re-query StopForumSpam for every account.
        </p>
        <PurgeButton
          path={`${ENDPOINT}/purge`} count={totalRows} label={`Purge all ${totalRows} entries`} onDone={reload}
          confirmText="Delete all StopForumSpam cache entries? The next scan will re-query the API for every account."
        />
      </div>
    </CachePage>
  )
}
