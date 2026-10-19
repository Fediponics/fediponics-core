import { dbClient } from './client.js'
import { getAppSetting } from './app-settings.js'
import { createHmacHasher } from './hmac-secret.js'
import { nowUnix } from './time.js'
import { REPUTATION_CACHE_MAX_TTL_DAYS } from './hashed-value-cache.js'

// HMAC-SHA256 of the raw email/IP. The cache stores only the hash so the row
// itself contains no recoverable PII; a per-install secret blocks brute-force
// of the small IPv4 space.
export const hashIpqsCacheKey = createHmacHasher('ipqs_cache_key_secret')

export const IPQS_CACHE_DEFAULTS = {
  ttl_days: 14,
  max_rows_per_type: 5000,
}

export interface IpqsCacheStats {
  email_count: number
  ip_count: number
  abuseipdb_ip_count: number
  email_oldest_at: number | null
  ip_oldest_at: number | null
  abuseipdb_ip_oldest_at: number | null
  ttl_days: number
  max_rows_per_type: number
  instances: { instance_url: string; count: number }[]
}

export function getIpqsCacheSetting(key: 'ttl_days' | 'max_rows_per_type'): number {
  const raw = getAppSetting(`ipqs_cache_${key}`)
  const n = raw !== null ? Number(raw) : IPQS_CACHE_DEFAULTS[key]
  return key === 'ttl_days' ? Math.min(n, REPUTATION_CACHE_MAX_TTL_DAYS) : n
}

export async function getIpqsCacheEntry<T>(type: 'email' | 'ip' | 'abuseipdb_ip', key: string): Promise<T | null> {
  const ttlSeconds = getIpqsCacheSetting('ttl_days') * 86400
  const hashed = hashIpqsCacheKey(key)
  const now = nowUnix()
  const row = await dbClient.get<{ result: string }>(
    'SELECT result FROM ipqs_cache WHERE type = ? AND key = ? AND last_used_at > ?', [type, hashed, now - ttlSeconds]
  )
  if (!row) return null
  await dbClient.run('UPDATE ipqs_cache SET last_used_at = ? WHERE type = ? AND key = ?', [now, type, hashed])
  return JSON.parse(row.result) as T
}

export async function setIpqsCacheEntry(type: 'email' | 'ip' | 'abuseipdb_ip', key: string, result: unknown, instanceUrl?: string): Promise<void> {
  const hashed = hashIpqsCacheKey(key)
  const now = nowUnix()
  await dbClient.run(
    `INSERT INTO ipqs_cache (type, key, result, instance_url, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (type, key) DO UPDATE SET
       result = excluded.result, instance_url = excluded.instance_url,
       created_at = excluded.created_at, last_used_at = excluded.last_used_at`,
    [type, hashed, JSON.stringify(result), instanceUrl ?? null, now, now]
  )
  await pruneIpqsCache()
}

export async function pruneIpqsCache(): Promise<void> {
  const ttlSeconds = getIpqsCacheSetting('ttl_days') * 86400
  const maxRows = getIpqsCacheSetting('max_rows_per_type')
  await dbClient.run('DELETE FROM ipqs_cache WHERE last_used_at < ?', [nowUnix() - ttlSeconds])
  for (const type of ['email', 'ip', 'abuseipdb_ip'] as const) {
    const { c } = (await dbClient.get<{ c: number }>('SELECT COUNT(*) as c FROM ipqs_cache WHERE type = ?', [type]))!
    if (c > maxRows) {
      await dbClient.run(
        'DELETE FROM ipqs_cache WHERE type = ? AND key IN (SELECT key FROM ipqs_cache WHERE type = ? ORDER BY last_used_at ASC LIMIT ?)',
        [type, type, c - maxRows]
      )
    }
  }
}

export async function getIpqsCacheStats(): Promise<IpqsCacheStats> {
  const emailRow = (await dbClient.get<{ c: number; oldest: number | null }>('SELECT COUNT(*) as c, MIN(created_at) as oldest FROM ipqs_cache WHERE type = ?', ['email']))!
  const ipRow = (await dbClient.get<{ c: number; oldest: number | null }>('SELECT COUNT(*) as c, MIN(created_at) as oldest FROM ipqs_cache WHERE type = ?', ['ip']))!
  const abuseipdbIpRow = (await dbClient.get<{ c: number; oldest: number | null }>('SELECT COUNT(*) as c, MIN(created_at) as oldest FROM ipqs_cache WHERE type = ?', ['abuseipdb_ip']))!
  const instanceRows = await dbClient.all<{ instance_url: string; count: number }>(
    `SELECT COALESCE(instance_url, 'unknown') as instance_url, COUNT(*) as count
     FROM ipqs_cache GROUP BY instance_url ORDER BY count DESC`
  )
  return {
    email_count: emailRow.c,
    ip_count: ipRow.c,
    abuseipdb_ip_count: abuseipdbIpRow.c,
    email_oldest_at: emailRow.oldest,
    ip_oldest_at: ipRow.oldest,
    abuseipdb_ip_oldest_at: abuseipdbIpRow.oldest,
    ttl_days: getIpqsCacheSetting('ttl_days'),
    max_rows_per_type: getIpqsCacheSetting('max_rows_per_type'),
    instances: instanceRows,
  }
}

export async function purgeIpqsCache(): Promise<void> {
  await dbClient.run('DELETE FROM ipqs_cache')
}
