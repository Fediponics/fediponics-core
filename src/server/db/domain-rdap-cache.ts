import db from './client.js'
import type { DomainRdapData } from '../../shared/scanner-dns-types.js'

const HIT_TTL_SECONDS = 30 * 86400
const MISS_TTL_SECONDS = 1 * 86400
const MAX_ROWS = 10000

export const DOMAIN_RDAP_CACHE_LIMITS = {
  hit_ttl_days: 30,
  miss_ttl_days: 1,
  max_rows: MAX_ROWS,
}

export interface DomainRdapCacheStats {
  total: number
  hits: number
  misses: number
  oldest_at: number | null
  newest_at: number | null
  hit_ttl_days: number
  miss_ttl_days: number
  max_rows: number
}

export function getDomainRdapCacheEntry(domain: string): { data: DomainRdapData | null } | null {
  const key = domain.toLowerCase()
  const row = db.prepare(
    'SELECT rdap_data, fetched_at FROM domain_rdap_cache WHERE domain = ?'
  ).get(key) as { rdap_data: string | null; fetched_at: number } | undefined
  if (!row) return null

  const ageSeconds = Math.floor(Date.now() / 1000) - row.fetched_at
  const ttl = row.rdap_data ? HIT_TTL_SECONDS : MISS_TTL_SECONDS
  if (ageSeconds > ttl) return null

  return {
    data: row.rdap_data ? JSON.parse(row.rdap_data) as DomainRdapData : null,
  }
}

export function setDomainRdapCacheEntry(domain: string, data: DomainRdapData | null): void {
  const key = domain.toLowerCase()
  db.prepare(
    'INSERT OR REPLACE INTO domain_rdap_cache (domain, rdap_data, fetched_at) VALUES (?, ?, unixepoch())'
  ).run(key, data ? JSON.stringify(data) : null)
  // Pruning is two DELETEs + a COUNT — too heavy to run on every write. Skim
  // ~2% of writes which still keeps the table bounded over time.
  if (Math.random() < 0.02) pruneDomainRdapCache()
}

function pruneDomainRdapCache(): void {
  db.prepare('DELETE FROM domain_rdap_cache WHERE rdap_data IS NULL AND fetched_at < unixepoch() - ?').run(MISS_TTL_SECONDS)
  db.prepare('DELETE FROM domain_rdap_cache WHERE rdap_data IS NOT NULL AND fetched_at < unixepoch() - ?').run(HIT_TTL_SECONDS)
  const { c } = db.prepare('SELECT COUNT(*) as c FROM domain_rdap_cache').get() as { c: number }
  if (c > MAX_ROWS) {
    db.prepare(
      'DELETE FROM domain_rdap_cache WHERE domain IN (SELECT domain FROM domain_rdap_cache ORDER BY fetched_at ASC LIMIT ?)'
    ).run(c - MAX_ROWS)
  }
}

export function getDomainRdapCacheStats(): DomainRdapCacheStats {
  const row = db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN rdap_data IS NOT NULL THEN 1 ELSE 0 END) as hits,
      SUM(CASE WHEN rdap_data IS NULL THEN 1 ELSE 0 END) as misses,
      MIN(fetched_at) as oldest,
      MAX(fetched_at) as newest
    FROM domain_rdap_cache
  `).get() as { total: number; hits: number | null; misses: number | null; oldest: number | null; newest: number | null }

  return {
    total: row.total,
    hits: row.hits ?? 0,
    misses: row.misses ?? 0,
    oldest_at: row.oldest,
    newest_at: row.newest,
    hit_ttl_days: DOMAIN_RDAP_CACHE_LIMITS.hit_ttl_days,
    miss_ttl_days: DOMAIN_RDAP_CACHE_LIMITS.miss_ttl_days,
    max_rows: DOMAIN_RDAP_CACHE_LIMITS.max_rows,
  }
}

export function purgeDomainRdapCache(): number {
  return db.prepare('DELETE FROM domain_rdap_cache').run().changes
}

// Used to retry transient RDAP failures (rate limits, 5xx) without waiting
// for the 1-day miss TTL. Successful lookups are kept since they're stable.
export function purgeDomainRdapCacheMisses(): number {
  return db.prepare('DELETE FROM domain_rdap_cache WHERE rdap_data IS NULL').run().changes
}
