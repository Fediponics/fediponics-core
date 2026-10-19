import { dbClient } from './client.js'
import { getAppSetting } from './app-settings.js'
import { createHmacHasher } from './hmac-secret.js'
import { nowUnix } from './time.js'

// Shared mechanics for a simple "one JSON value per hashed key, sliding
// TTL, row cap" cache table. ipqs_cache/domain_rdap_cache predate this and
// have their own wrinkles, so they're left as-is; this factory is for new
// caches of this shape.
//
// `table` is always a fixed literal from the call site, never user
// input, so interpolating it into SQL is safe.
// Longest a cached reputation result may go unused before it expires. A
// stored setting can shorten this, never lengthen it.
export const REPUTATION_CACHE_MAX_TTL_DAYS = 14

export interface HashedValueCacheOptions {
  table: string
  settingsPrefix: string
  defaults: { ttl_days: number; max_rows: number }
  hmacSecretSettingKey: string
  // Fraction of writes that trigger a prune pass (full table scan + delete).
  // Defaults to 1 (every write); pass something like 0.02 to skim instead,
  // for caches written to on the scan hot path.
  pruneSampleRate?: number
}

export function createHashedValueCache<T>(opts: HashedValueCacheOptions) {
  const hashKey = createHmacHasher(opts.hmacSecretSettingKey)
  const sampleRate = opts.pruneSampleRate ?? 1

  function getSetting(key: 'ttl_days' | 'max_rows'): number {
    const raw = getAppSetting(`${opts.settingsPrefix}_${key}`)
    const n = raw !== null ? Number(raw) : opts.defaults[key]
    return key === 'ttl_days' ? Math.min(n, REPUTATION_CACHE_MAX_TTL_DAYS) : n
  }

  async function get(rawKey: string): Promise<T | null> {
    const ttlSeconds = getSetting('ttl_days') * 86400
    const hashed = hashKey(rawKey)
    const now = nowUnix()
    const row = await dbClient.get<{ value: string }>(
      `SELECT value FROM ${opts.table} WHERE key = ? AND last_used_at > ?`, [hashed, now - ttlSeconds]
    )
    if (!row) return null
    await dbClient.run(`UPDATE ${opts.table} SET last_used_at = ? WHERE key = ?`, [now, hashed])
    return JSON.parse(row.value) as T
  }

  async function set(rawKey: string, value: T): Promise<void> {
    const hashed = hashKey(rawKey)
    const now = nowUnix()
    await dbClient.run(
      `INSERT INTO ${opts.table} (key, value, created_at, last_used_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, created_at = excluded.created_at, last_used_at = excluded.last_used_at`,
      [hashed, JSON.stringify(value), now, now]
    )
    if (sampleRate >= 1 || Math.random() < sampleRate) await prune()  // nosemgrep: ajinabraham.njsscan.crypto.crypto_node.node_insecure_random_generator
  }

  async function prune(): Promise<void> {
    const ttlSeconds = getSetting('ttl_days') * 86400
    const maxRows = getSetting('max_rows')
    await dbClient.run(`DELETE FROM ${opts.table} WHERE last_used_at < ?`, [nowUnix() - ttlSeconds])
    const { c } = (await dbClient.get<{ c: number }>(`SELECT COUNT(*) as c FROM ${opts.table}`))!
    if (c > maxRows) {
      await dbClient.run(
        `DELETE FROM ${opts.table} WHERE key IN (SELECT key FROM ${opts.table} ORDER BY last_used_at ASC LIMIT ?)`,
        [c - maxRows]
      )
    }
  }

  async function purge(): Promise<number> {
    return (await dbClient.run(`DELETE FROM ${opts.table}`)).changes
  }

  async function allValues(): Promise<T[]> {
    const rows = await dbClient.all<{ value: string }>(`SELECT value FROM ${opts.table}`)
    return rows.map((r) => JSON.parse(r.value) as T)
  }

  async function count(): Promise<number> {
    const { c } = (await dbClient.get<{ c: number }>(`SELECT COUNT(*) as c FROM ${opts.table}`))!
    return c
  }

  async function oldestAt(): Promise<number | null> {
    const row = (await dbClient.get<{ oldest: number | null }>(`SELECT MIN(created_at) as oldest FROM ${opts.table}`))!
    return row.oldest
  }

  return { get, set, prune, purge, getSetting, allValues, count, oldestAt }
}
