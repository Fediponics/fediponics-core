import { formatDateTime } from '../lib/formatDate.ts'
import { useCacheStats } from '../lib/useCacheStats.ts'
import { CachePage, PurgeButton, StatList, StatRow } from './CacheAdmin.tsx'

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

const ENDPOINT = '/api/app/domain-rdap-cache'

function formatDate(ts: number | null): string {
  if (!ts) return '—'
  return formatDateTime(new Date(ts * 1000))
}

export default function DomainRdapCacheTab() {
  const { stats, loading, error, reload } = useCacheStats<CacheStats>(ENDPOINT)
  const total = stats?.total ?? 0
  const misses = stats?.misses ?? 0

  return (
    <CachePage
      title="Domain RDAP Cache"
      description={<>
        Registration data (age, registrar, status, DNSSEC) for email-domain RDAP lookups. Shared across all instances.
        Subdomains map to the registered domain, so multiple subdomains share one entry.
      </>}
      loading={loading}
      error={error}
    >
      <StatList>
        <StatRow label="Total entries">
          <span className="text-sm font-medium text-gray-900">{total} <span className="text-gray-400 font-normal">/ {stats?.max_rows ?? 0} max</span></span>
        </StatRow>
        <StatRow label="Hits" hint="registration data found">
          <span className="text-sm font-medium text-green-700 tabular-nums">{stats?.hits ?? 0}</span>
        </StatRow>
        <StatRow label="Misses" hint="404 / unsupported TLD">
          <span className="text-sm font-medium text-gray-500 tabular-nums">{misses}</span>
        </StatRow>
        <StatRow label="Oldest entry">
          <span className="text-sm text-gray-700">{formatDate(stats?.oldest_at ?? null)}</span>
        </StatRow>
        <StatRow label="Newest entry">
          <span className="text-sm text-gray-700">{formatDate(stats?.newest_at ?? null)}</span>
        </StatRow>
      </StatList>

      <div>
        <h3 className="text-sm font-semibold text-gray-700 mb-2">TTL <span className="text-xs font-normal text-gray-400">(hardcoded)</span></h3>
        <StatList>
          <StatRow label="Hit TTL">
            <span className="text-sm text-gray-700">{stats?.hit_ttl_days ?? 0} days</span>
          </StatRow>
          <StatRow label="Miss TTL">
            <span className="text-sm text-gray-700">{stats?.miss_ttl_days ?? 0} day</span>
          </StatRow>
        </StatList>
        <p className="text-xs text-gray-500 mt-2">
          Domain registration data is effectively immutable, so hits get a long TTL. Misses (transient failures or unsupported TLDs) expire quickly so we retry.
        </p>
      </div>

      <div className="pt-4 border-t border-gray-100 space-y-3">
        <h3 className="text-sm font-semibold text-gray-700">Purge</h3>
        <div className="flex flex-wrap items-center gap-3">
          <PurgeButton
            path={`${ENDPOINT}/purge-misses`} count={misses} label={`Purge ${misses} miss entries`} tone="neutral" onDone={reload}
            title="Useful after a transient rdap.org outage — lets the next scan retry."
          />
          <PurgeButton
            path={`${ENDPOINT}/purge`} count={total} label={`Purge all ${total} entries`} onDone={reload}
            confirmText="Delete all RDAP cache entries? The next scan will re-query rdap.org for every non-top-domain account."
          />
        </div>
      </div>
    </CachePage>
  )
}
