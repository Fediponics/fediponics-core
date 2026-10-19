import { createHashedValueCache } from './hashed-value-cache.js'

export const SFS_CACHE_DEFAULTS = {
  ttl_days: 14,
  max_rows: 5000,
}

export interface SfsCacheStats {
  count: number
  listed_count: number
  not_listed_count: number
  oldest_at: number | null
  ttl_days: number
  max_rows: number
}

// Frequency (0 = not listed) keyed by an HMAC-hash of the email, so the
// row holds no recoverable PII. Writes only skim-prune (2%) rather than
// every write, since this runs on the scan hot path.
const cache = createHashedValueCache<number>({
  table: 'sfs_cache',
  settingsPrefix: 'sfs_cache',
  defaults: SFS_CACHE_DEFAULTS,
  hmacSecretSettingKey: 'sfs_cache_key_secret',
  pruneSampleRate: 0.02,
})

// Returns the cached listing frequency (0 = not listed), or null on a cache miss.
export async function getSfsCacheEntry(email: string): Promise<number | null> {
  return cache.get(email)
}

export async function setSfsCacheEntry(email: string, frequency: number): Promise<void> {
  await cache.set(email, frequency)
}

export async function getSfsCacheStats(): Promise<SfsCacheStats> {
  const values = await cache.allValues()
  const listed = values.filter((frequency) => frequency > 0).length
  return {
    count: values.length,
    listed_count: listed,
    not_listed_count: values.length - listed,
    oldest_at: await cache.oldestAt(),
    ttl_days: cache.getSetting('ttl_days'),
    max_rows: cache.getSetting('max_rows'),
  }
}

export async function pruneSfsCache(): Promise<void> {
  await cache.prune()
}

export async function purgeSfsCache(): Promise<number> {
  return cache.purge()
}
