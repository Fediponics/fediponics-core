import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  const { vi } = await import('vitest')
  vi.resetModules()
  return import('./index.js')
}

describe('SFS cache', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => { db = await getDb() })

  it('returns null on cache miss', async () => {
    expect(await db.getSfsCacheEntry('nobody@example.com')).toBeNull()
  })

  it('stores and retrieves a listed entry', async () => {
    await db.setSfsCacheEntry('spammer@example.com', 42)
    expect(await db.getSfsCacheEntry('spammer@example.com')).toBe(42)
  })

  it('stores and retrieves a not-listed (0) entry', async () => {
    await db.setSfsCacheEntry('clean@example.com', 0)
    expect(await db.getSfsCacheEntry('clean@example.com')).toBe(0)
  })

  it('overwrites an existing entry', async () => {
    await db.setSfsCacheEntry('a@b.com', 10)
    await db.setSfsCacheEntry('a@b.com', 99)
    expect(await db.getSfsCacheEntry('a@b.com')).toBe(99)
  })

  it('returns null for expired entries (TTL = 0 days)', async () => {
    db.setAppSetting('sfs_cache_ttl_days', '0')
    await db.setSfsCacheEntry('old@example.com', 5)
    expect(await db.getSfsCacheEntry('old@example.com')).toBeNull()
  })

  it('keeps row count at or below max_rows after pruning', async () => {
    // Pruning only runs on a sample of writes (skim strategy, like domain_rdap_cache) —
    // force it to run on every write so the cap is deterministically observable here.
    vi.spyOn(Math, 'random').mockReturnValue(0)
    db.setAppSetting('sfs_cache_max_rows', '3')
    for (let i = 0; i < 6; i++) {
      await db.setSfsCacheEntry(`user${i}@example.com`, i)
    }
    const stats = await db.getSfsCacheStats()
    expect(stats.count).toBeLessThanOrEqual(3)
    vi.restoreAllMocks()
  })

  it('purgeSfsCache clears all entries', async () => {
    await db.setSfsCacheEntry('a@b.com', 1)
    await db.setSfsCacheEntry('c@d.com', 0)
    await db.purgeSfsCache()
    expect(await db.getSfsCacheEntry('a@b.com')).toBeNull()
    expect(await db.getSfsCacheEntry('c@d.com')).toBeNull()
  })
})

describe('SFS cache stats', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => { db = await getDb() })

  it('reports zero counts on empty cache', async () => {
    const stats = await db.getSfsCacheStats()
    expect(stats.count).toBe(0)
    expect(stats.listed_count).toBe(0)
    expect(stats.not_listed_count).toBe(0)
    expect(stats.oldest_at).toBeNull()
  })

  it('counts listed and not-listed entries separately', async () => {
    await db.setSfsCacheEntry('a@b.com', 5)
    await db.setSfsCacheEntry('c@d.com', 1)
    await db.setSfsCacheEntry('e@f.com', 0)
    const stats = await db.getSfsCacheStats()
    expect(stats.count).toBe(3)
    expect(stats.listed_count).toBe(2)
    expect(stats.not_listed_count).toBe(1)
  })

  it('returns configured ttl_days and max_rows', async () => {
    db.setAppSetting('sfs_cache_ttl_days', '7')
    db.setAppSetting('sfs_cache_max_rows', '1000')
    const stats = await db.getSfsCacheStats()
    expect(stats.ttl_days).toBe(7)
    expect(stats.max_rows).toBe(1000)
  })

  it('returns default ttl_days and max_rows when not configured', async () => {
    const stats = await db.getSfsCacheStats()
    expect(stats.ttl_days).toBe(db.SFS_CACHE_DEFAULTS.ttl_days)
    expect(stats.max_rows).toBe(db.SFS_CACHE_DEFAULTS.max_rows)
  })

  it('sets oldest_at to a recent timestamp after inserting an entry', async () => {
    const before = Math.floor(Date.now() / 1000) - 1
    await db.setSfsCacheEntry('x@y.com', 0)
    const stats = await db.getSfsCacheStats()
    expect(stats.oldest_at).toBeGreaterThan(before)
  })

  it('reflects zero counts after purge', async () => {
    await db.setSfsCacheEntry('a@b.com', 3)
    await db.purgeSfsCache()
    const stats = await db.getSfsCacheStats()
    expect(stats.count).toBe(0)
  })
})
