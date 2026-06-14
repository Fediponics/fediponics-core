import { createHmac, randomBytes } from 'node:crypto'
import db from './client.js'
import { getAppSetting, setAppSetting } from './app-settings.js'

let cachedSecret: string | null = null
function getCacheKeySecret(): string {
  if (cachedSecret) return cachedSecret
  let secret = getAppSetting('ipqs_cache_key_secret')
  if (!secret) {
    secret = randomBytes(32).toString('hex')
    setAppSetting('ipqs_cache_key_secret', secret)
  }
  cachedSecret = secret
  return secret
}

// HMAC-SHA256 of the raw email/IP. The cache stores only the hash so the row
// itself contains no recoverable PII; a per-install secret blocks brute-force
// of the small IPv4 space.
export function hashIpqsCacheKey(rawKey: string): string {
  return createHmac('sha256', getCacheKeySecret()).update(rawKey).digest('hex')
}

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
  return raw !== null ? Number(raw) : IPQS_CACHE_DEFAULTS[key]
}

export function getIpqsCacheEntry<T>(type: 'email' | 'ip' | 'abuseipdb_ip', key: string): T | null {
  const ttlSeconds = getIpqsCacheSetting('ttl_days') * 86400
  const hashed = hashIpqsCacheKey(key)
  const row = db.prepare(
    'SELECT result FROM ipqs_cache WHERE type = ? AND key = ? AND last_used_at > unixepoch() - ?'
  ).get(type, hashed, ttlSeconds) as { result: string } | undefined
  if (!row) return null
  db.prepare('UPDATE ipqs_cache SET last_used_at = unixepoch() WHERE type = ? AND key = ?').run(type, hashed)
  return JSON.parse(row.result) as T
}

export function setIpqsCacheEntry(type: 'email' | 'ip' | 'abuseipdb_ip', key: string, result: unknown, instanceUrl?: string): void {
  const hashed = hashIpqsCacheKey(key)
  db.prepare(
    'INSERT OR REPLACE INTO ipqs_cache (type, key, result, instance_url, created_at, last_used_at) VALUES (?, ?, ?, ?, unixepoch(), unixepoch())'
  ).run(type, hashed, JSON.stringify(result), instanceUrl ?? null)
  pruneIpqsCache()
}

function pruneIpqsCache(): void {
  const ttlSeconds = getIpqsCacheSetting('ttl_days') * 86400
  const maxRows = getIpqsCacheSetting('max_rows_per_type')
  db.prepare('DELETE FROM ipqs_cache WHERE last_used_at < unixepoch() - ?').run(ttlSeconds)
  for (const type of ['email', 'ip', 'abuseipdb_ip'] as const) {
    const { c } = db.prepare('SELECT COUNT(*) as c FROM ipqs_cache WHERE type = ?').get(type) as { c: number }
    if (c > maxRows) {
      db.prepare(
        'DELETE FROM ipqs_cache WHERE type = ? AND key IN (SELECT key FROM ipqs_cache WHERE type = ? ORDER BY last_used_at ASC LIMIT ?)'
      ).run(type, type, c - maxRows)
    }
  }
}

export function getIpqsCacheStats(): IpqsCacheStats {
  const emailRow = db.prepare('SELECT COUNT(*) as c, MIN(created_at) as oldest FROM ipqs_cache WHERE type = ?').get('email') as { c: number; oldest: number | null }
  const ipRow = db.prepare('SELECT COUNT(*) as c, MIN(created_at) as oldest FROM ipqs_cache WHERE type = ?').get('ip') as { c: number; oldest: number | null }
  const abuseipdbIpRow = db.prepare('SELECT COUNT(*) as c, MIN(created_at) as oldest FROM ipqs_cache WHERE type = ?').get('abuseipdb_ip') as { c: number; oldest: number | null }
  const instanceRows = db.prepare(
    `SELECT COALESCE(instance_url, 'unknown') as instance_url, COUNT(*) as count
     FROM ipqs_cache GROUP BY instance_url ORDER BY count DESC`
  ).all() as { instance_url: string; count: number }[]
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

export function purgeIpqsCache(): void {
  db.prepare('DELETE FROM ipqs_cache').run()
}
