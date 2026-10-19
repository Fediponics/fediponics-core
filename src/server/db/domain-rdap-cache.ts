import { dbClient } from './client.js'
import { nowUnix } from './time.js'
import { createHmacHasher } from './hmac-secret.js'
import { REPUTATION_CACHE_MAX_TTL_DAYS } from './hashed-value-cache.js'
import type { DomainRdapData } from '../../shared/scanner-dns-types.js'

const HIT_TTL_DAYS = REPUTATION_CACHE_MAX_TTL_DAYS
const HIT_TTL_SECONDS = HIT_TTL_DAYS * 86400
const MISS_TTL_SECONDS = 1 * 86400
const MAX_ROWS = 10000

export const DOMAIN_RDAP_CACHE_LIMITS = {
  hit_ttl_days: HIT_TTL_DAYS,
  miss_ttl_days: 1,
  max_rows: MAX_ROWS,
}

// The `domain` column holds a keyed hash, never the domain itself.
const hashDomain = createHmacHasher('domain_rdap_cache_key_secret')
const cacheKey = (domain: string): string => hashDomain(domain.toLowerCase())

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

export async function getDomainRdapCacheEntry(domain: string): Promise<{ data: DomainRdapData | null } | null> {
  const key = cacheKey(domain)
  const row = await dbClient.get<{ rdap_data: string | null; fetched_at: number }>(
    'SELECT rdap_data, fetched_at FROM domain_rdap_cache WHERE domain = ?', [key]
  )
  if (!row) return null

  const ageSeconds = nowUnix() - row.fetched_at
  const ttl = row.rdap_data ? HIT_TTL_SECONDS : MISS_TTL_SECONDS
  if (ageSeconds > ttl) return null

  return {
    data: row.rdap_data ? JSON.parse(row.rdap_data) as DomainRdapData : null,
  }
}

export async function setDomainRdapCacheEntry(domain: string, data: DomainRdapData | null): Promise<void> {
  const key = cacheKey(domain)
  await dbClient.run(
    `INSERT INTO domain_rdap_cache (domain, rdap_data, fetched_at) VALUES (?, ?, ?)
     ON CONFLICT (domain) DO UPDATE SET rdap_data = excluded.rdap_data, fetched_at = excluded.fetched_at`,
    [key, data ? JSON.stringify(data) : null, nowUnix()]
  )
  // Pruning is two DELETEs + a COUNT — too heavy to run on every write. Skim
  // ~2% of writes which still keeps the table bounded over time.
  if (Math.random() < 0.02) await pruneDomainRdapCache()  // nosemgrep: ajinabraham.njsscan.crypto.crypto_node.node_insecure_random_generator
}

export async function pruneDomainRdapCache(): Promise<void> {
  const now = nowUnix()
  await dbClient.run('DELETE FROM domain_rdap_cache WHERE rdap_data IS NULL AND fetched_at < ?', [now - MISS_TTL_SECONDS])
  await dbClient.run('DELETE FROM domain_rdap_cache WHERE rdap_data IS NOT NULL AND fetched_at < ?', [now - HIT_TTL_SECONDS])
  const { c } = (await dbClient.get<{ c: number }>('SELECT COUNT(*) as c FROM domain_rdap_cache'))!
  if (c > MAX_ROWS) {
    await dbClient.run(
      'DELETE FROM domain_rdap_cache WHERE domain IN (SELECT domain FROM domain_rdap_cache ORDER BY fetched_at ASC LIMIT ?)',
      [c - MAX_ROWS]
    )
  }
}

export async function getDomainRdapCacheStats(): Promise<DomainRdapCacheStats> {
  const row = (await dbClient.get<{ total: number; hits: number | null; misses: number | null; oldest: number | null; newest: number | null }>(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN rdap_data IS NOT NULL THEN 1 ELSE 0 END) as hits,
      SUM(CASE WHEN rdap_data IS NULL THEN 1 ELSE 0 END) as misses,
      MIN(fetched_at) as oldest,
      MAX(fetched_at) as newest
    FROM domain_rdap_cache
  `))!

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

export async function purgeDomainRdapCache(): Promise<number> {
  return (await dbClient.run('DELETE FROM domain_rdap_cache')).changes
}

// Used to retry transient RDAP failures (rate limits, 5xx) without waiting
// for the 1-day miss TTL. Successful lookups are kept since they're stable.
export async function purgeDomainRdapCacheMisses(): Promise<number> {
  return (await dbClient.run('DELETE FROM domain_rdap_cache WHERE rdap_data IS NULL')).changes
}
