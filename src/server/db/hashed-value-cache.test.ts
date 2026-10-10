import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

// The factory behind sfs_cache (see sfs-cache.test.ts for that cache's own
// behaviour). Tested directly because the properties that matter here are
// properties of the mechanism, not of any one cache: that a raw key never
// reaches the table, that the TTL slides on use, and that the row cap evicts
// by last use rather than by age.
//
// It runs against the real sfs_cache table — the only table of this shape —
// under its own settings prefix, so ttl/max_rows can be driven independently
// of the SFS defaults.

async function getModule() {
  vi.resetModules()
  const index = await import('./index.js')
  const rawDb = index.default
  const { createHashedValueCache } = await import('./hashed-value-cache.js')
  return { index, rawDb, createHashedValueCache }
}

type Mod = Awaited<ReturnType<typeof getModule>>

interface Row { key: string; value: string; created_at: number; last_used_at: number }

describe('createHashedValueCache', () => {
  let m: Mod
  let cache: ReturnType<typeof m.createHashedValueCache<number>>

  const DEFAULTS = { ttl_days: 14, max_rows: 5000 }

  beforeEach(async () => {
    m = await getModule()
    cache = m.createHashedValueCache<number>({
      table: 'sfs_cache',
      settingsPrefix: 'test_cache',
      defaults: DEFAULTS,
      hmacSecretSettingKey: 'test_cache_key_secret',
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const rows = (): Row[] => m.rawDb.prepare('SELECT * FROM sfs_cache').all() as Row[]
  const rowFor = (): Row => rows()[0]
  const touch = (key: string, lastUsedAt: number) =>
    m.rawDb.prepare('UPDATE sfs_cache SET last_used_at = ? WHERE key = ?').run(lastUsedAt, key)

  describe('key hashing', () => {
    it('never writes the raw key to the table', async () => {
      // The whole privacy claim of this cache: a row must carry nothing
      // recoverable. Anyone with the database file must not be able to read
      // back the email addresses that were looked up.
      await cache.set('spammer@example.com', 42)

      const serialised = JSON.stringify(rows())
      expect(serialised).not.toContain('spammer@example.com')
      expect(serialised).not.toContain('spammer')
      expect(serialised).not.toContain('example.com')
    })

    it('stores the key as a fixed-length HMAC digest', async () => {
      await cache.set('a@example.com', 1)
      expect(rowFor().key).toMatch(/^[0-9a-f]{64}$/)
    })

    it('gives short and long keys the same shape, so length leaks nothing', async () => {
      await cache.set('a@b.co', 1)
      const short = rowFor().key
      await cache.purge()
      await cache.set(`${'x'.repeat(500)}@example.com`, 1)

      expect(rowFor().key).toHaveLength(short.length)
    })

    it('maps one key to exactly one row however often it is written', async () => {
      await cache.set('a@example.com', 1)
      await cache.set('a@example.com', 2)
      expect(await cache.count()).toBe(1)
      expect(await cache.get('a@example.com')).toBe(2)
    })

    it('keeps distinct keys in distinct rows', async () => {
      await cache.set('a@example.com', 1)
      await cache.set('b@example.com', 2)

      expect(await cache.count()).toBe(2)
      expect(await cache.get('a@example.com')).toBe(1)
      expect(await cache.get('b@example.com')).toBe(2)
    })
  })

  describe('sliding TTL', () => {
    it('bumps last_used_at on a read', async () => {
      await cache.set('a@example.com', 7)
      const { key } = rowFor()
      const longAgo = Math.floor(Date.now() / 1000) - 10 * 86400
      touch(key, longAgo)

      expect(await cache.get('a@example.com')).toBe(7)
      expect(rowFor().last_used_at).toBeGreaterThan(longAgo)
    })

    it('keeps an entry that is old but still in use', async () => {
      // Expiry keys on last_used_at, not created_at. An address looked up
      // every day should stay cached however long ago it first appeared —
      // re-fetching it would be a pointless upstream call.
      m.index.setAppSetting('test_cache_ttl_days', '2')
      await cache.set('a@example.com', 7)
      const now = Math.floor(Date.now() / 1000)
      m.rawDb.prepare('UPDATE sfs_cache SET created_at = ?').run(now - 90 * 86400)

      expect(await cache.get('a@example.com')).toBe(7)
    })

    it('expires an entry that has not been used within the TTL', async () => {
      m.index.setAppSetting('test_cache_ttl_days', '2')
      await cache.set('a@example.com', 7)
      touch(rowFor().key, Math.floor(Date.now() / 1000) - 3 * 86400)

      expect(await cache.get('a@example.com')).toBeNull()
    })

    it('treats an entry exactly on the TTL boundary as expired', async () => {
      // `last_used_at > now - ttl`, so the boundary second is a miss. Pinned
      // because flipping it to >= is an easy and invisible change.
      vi.useFakeTimers()
      m.index.setAppSetting('test_cache_ttl_days', '2')
      await cache.set('a@example.com', 7)
      touch(rowFor().key, Math.floor(Date.now() / 1000) - 2 * 86400)

      expect(await cache.get('a@example.com')).toBeNull()
    })

    it('leaves an expired row in place for prune to collect', async () => {
      // A miss does not delete: cleanup is prune's job, so a read stays a
      // single SELECT on the scan hot path.
      m.index.setAppSetting('test_cache_ttl_days', '2')
      await cache.set('a@example.com', 7)
      touch(rowFor().key, Math.floor(Date.now() / 1000) - 3 * 86400)
      await cache.get('a@example.com')

      expect(await cache.count()).toBe(1)
    })
  })

  describe('row cap eviction', () => {
    it('evicts the least recently USED, not the oldest created', async () => {
      // The distinction that matters: a hot entry created long ago must
      // survive over a cold one created recently. Rewriting the ORDER BY to
      // created_at would still keep the table under its cap — and would
      // quietly evict exactly the rows worth keeping.
      const now = Math.floor(Date.now() / 1000)
      await cache.set('hot@example.com', 1)
      await cache.set('cold@example.com', 2)
      await cache.set('tepid@example.com', 3)

      const keyOf = (n: number) => rows()[n].key
      // hot: created first, used just now. cold: created later, untouched for a week.
      m.rawDb.prepare('UPDATE sfs_cache SET created_at = ? WHERE key = ?').run(now - 90 * 86400, keyOf(0))
      touch(keyOf(0), now)
      touch(keyOf(1), now - 7 * 86400)
      touch(keyOf(2), now - 3 * 86400)

      m.index.setAppSetting('test_cache_max_rows', '2')
      await cache.set('new@example.com', 4) // triggers a prune

      expect(await cache.count()).toBe(2)
      expect(await cache.get('hot@example.com')).toBe(1)
      expect(await cache.get('cold@example.com')).toBeNull()
    })

    it('drops expired rows before applying the cap', async () => {
      m.index.setAppSetting('test_cache_ttl_days', '1')
      await cache.set('stale@example.com', 1)
      touch(rowFor().key, Math.floor(Date.now() / 1000) - 5 * 86400)
      await cache.set('fresh@example.com', 2) // triggers a prune

      expect(await cache.count()).toBe(1)
      expect(await cache.get('fresh@example.com')).toBe(2)
    })

    it('leaves the table alone while it is under the cap', async () => {
      m.index.setAppSetting('test_cache_max_rows', '10')
      for (let i = 0; i < 4; i++) await cache.set(`u${i}@example.com`, i)
      expect(await cache.count()).toBe(4)
    })
  })

  describe('prune sampling', () => {
    // Caches on the scan hot path skim rather than prune on every write; a
    // prune is a full table scan plus a COUNT.
    function skimCache() {
      return m.createHashedValueCache<number>({
        table: 'sfs_cache',
        settingsPrefix: 'test_cache',
        defaults: DEFAULTS,
        hmacSecretSettingKey: 'test_cache_key_secret',
        pruneSampleRate: 0.02,
      })
    }

    it('skips the prune on a write that does not win the sample', async () => {
      const skim = skimCache()
      m.index.setAppSetting('test_cache_max_rows', '2')
      vi.spyOn(Math, 'random').mockReturnValue(0.5) // above 0.02

      for (let i = 0; i < 5; i++) await skim.set(`u${i}@example.com`, i)
      expect(await skim.count()).toBe(5) // over the cap, deliberately
    })

    it('prunes on a write that does win the sample', async () => {
      const skim = skimCache()
      m.index.setAppSetting('test_cache_max_rows', '2')
      vi.spyOn(Math, 'random').mockReturnValue(0.5)
      for (let i = 0; i < 5; i++) await skim.set(`u${i}@example.com`, i)

      vi.spyOn(Math, 'random').mockReturnValue(0.001) // below 0.02
      await skim.set('trigger@example.com', 9)
      expect(await skim.count()).toBe(2)
    })

    it('prunes on every write when no sample rate is given', async () => {
      m.index.setAppSetting('test_cache_max_rows', '2')
      vi.spyOn(Math, 'random').mockReturnValue(0.99)
      for (let i = 0; i < 5; i++) await cache.set(`u${i}@example.com`, i)

      // The default rate is 1, which short-circuits the random check entirely.
      expect(await cache.count()).toBe(2)
    })
  })

  describe('settings', () => {
    it('falls back to the defaults when nothing is configured', () => {
      expect(cache.getSetting('ttl_days')).toBe(DEFAULTS.ttl_days)
      expect(cache.getSetting('max_rows')).toBe(DEFAULTS.max_rows)
    })

    it('reads an override from app settings, under its own prefix', () => {
      m.index.setAppSetting('test_cache_ttl_days', '3')
      expect(cache.getSetting('ttl_days')).toBe(3)
      expect(cache.getSetting('max_rows')).toBe(DEFAULTS.max_rows)
    })

    it('picks up a change without needing a new cache instance', () => {
      // Read per call, not captured at construction — an operator changing
      // the TTL in the admin UI must not need a restart to see it apply.
      m.index.setAppSetting('test_cache_ttl_days', '3')
      expect(cache.getSetting('ttl_days')).toBe(3)
      m.index.setAppSetting('test_cache_ttl_days', '9')
      expect(cache.getSetting('ttl_days')).toBe(9)
    })

    it('caps a stored TTL above 14 days', () => {
      m.index.setAppSetting('test_cache_ttl_days', '60')
      expect(cache.getSetting('ttl_days')).toBe(14)
    })
  })

  describe('reporting helpers', () => {
    it('purge empties the table and reports how many rows went', async () => {
      await cache.set('a@example.com', 1)
      await cache.set('b@example.com', 2)

      expect(await cache.purge()).toBe(2)
      expect(await cache.count()).toBe(0)
    })

    it('oldestAt is null on an empty table rather than 0', async () => {
      // Feeds an admin "oldest entry" display; a 0 would render as 1970.
      expect(await cache.oldestAt()).toBeNull()
    })

    it('oldestAt reports the earliest created_at', async () => {
      const now = Math.floor(Date.now() / 1000)
      await cache.set('a@example.com', 1)
      await cache.set('b@example.com', 2)
      m.rawDb.prepare('UPDATE sfs_cache SET created_at = ? WHERE key = ?').run(now - 5000, rows()[1].key)

      expect(await cache.oldestAt()).toBe(now - 5000)
    })

    it('rewriting a key resets its created_at', async () => {
      // A consequence of the upsert setting created_at = excluded.created_at:
      // created_at means "when this value was written", not "when this key
      // was first seen", which is what oldestAt then reports.
      const now = Math.floor(Date.now() / 1000)
      await cache.set('a@example.com', 1)
      m.rawDb.prepare('UPDATE sfs_cache SET created_at = ?').run(now - 5000)
      await cache.set('a@example.com', 2)

      expect(rowFor().created_at).toBeGreaterThan(now - 5000)
    })

    it('allValues returns the stored values, parsed', async () => {
      await cache.set('a@example.com', 1)
      await cache.set('b@example.com', 0)

      expect((await cache.allValues()).sort()).toEqual([0, 1])
    })

    it('allValues ignores the TTL, so stats count what is on disk', async () => {
      // count/allValues back an admin page describing the table itself, not
      // what a lookup would hit — an expired row still occupies space.
      m.index.setAppSetting('test_cache_ttl_days', '1')
      await cache.set('a@example.com', 1)
      touch(rowFor().key, Math.floor(Date.now() / 1000) - 5 * 86400)

      expect(await cache.count()).toBe(1)
      expect(await cache.allValues()).toEqual([1])
    })
  })
})
