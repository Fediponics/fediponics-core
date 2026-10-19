import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DomainRdapData } from '../../shared/scanner-dns-types.js'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

const sample: DomainRdapData = {
  registration_date: '2020-01-01T00:00:00Z',
  expiration_date: '2030-01-01T00:00:00Z',
  last_changed_date: '2023-06-01T00:00:00Z',
  registrar: 'Example Registrar',
  status: ['client transfer prohibited'],
  dnssec: true,
}

describe('domain_rdap_cache', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => { db = await getDb() })

  it('returns null on cache miss', async () => {
    expect(await db.getDomainRdapCacheEntry('nobody.example')).toBeNull()
  })

  it('stores and retrieves a hit', async () => {
    await db.setDomainRdapCacheEntry('example.com', sample)
    expect(await db.getDomainRdapCacheEntry('example.com')).toEqual({ data: sample })
  })

  it('lowercases the domain key on read and write', async () => {
    await db.setDomainRdapCacheEntry('Example.COM', sample)
    expect((await db.getDomainRdapCacheEntry('EXAMPLE.com'))?.data).toEqual(sample)
  })

  it('stores a null (negative) result', async () => {
    await db.setDomainRdapCacheEntry('unregistered.example', null)
    expect(await db.getDomainRdapCacheEntry('unregistered.example')).toEqual({ data: null })
  })

  it('overwrites an existing entry', async () => {
    await db.setDomainRdapCacheEntry('example.com', sample)
    const updated = { ...sample, registrar: 'New Registrar' }
    await db.setDomainRdapCacheEntry('example.com', updated)
    expect((await db.getDomainRdapCacheEntry('example.com'))?.data?.registrar).toBe('New Registrar')
  })

  it('expires a hit older than the hit TTL (14 days)', async () => {
    await db.setDomainRdapCacheEntry('example.com', sample)
    // Push fetched_at 15 days into the past.
    db.default.prepare('UPDATE domain_rdap_cache SET fetched_at = unixepoch() - ?')
      .run(15 * 86400)
    expect(await db.getDomainRdapCacheEntry('example.com')).toBeNull()
  })

  it('keeps a hit just under the hit TTL', async () => {
    await db.setDomainRdapCacheEntry('example.com', sample)
    // 13 days old — still fresh under the 14-day hit TTL.
    db.default.prepare('UPDATE domain_rdap_cache SET fetched_at = unixepoch() - ?')
      .run(13 * 86400)
    expect((await db.getDomainRdapCacheEntry('example.com'))?.data).toEqual(sample)
  })

  // Misses have a much shorter TTL than hits so transient failures don't
  // poison the cache for a month.
  it('expires a miss older than the miss TTL (1 day) even though the hit TTL would still cover it', async () => {
    await db.setDomainRdapCacheEntry('unregistered.example', null)
    db.default.prepare('UPDATE domain_rdap_cache SET fetched_at = unixepoch() - ?')
      .run(2 * 86400)
    expect(await db.getDomainRdapCacheEntry('unregistered.example')).toBeNull()
  })

  it('keeps a miss just under the miss TTL', async () => {
    await db.setDomainRdapCacheEntry('unregistered.example', null)
    db.default.prepare('UPDATE domain_rdap_cache SET fetched_at = unixepoch() - ?')
      .run(12 * 3600)
    expect(await db.getDomainRdapCacheEntry('unregistered.example')).toEqual({ data: null })
  })

  it('stores a keyed hash, not the domain', async () => {
    await db.setDomainRdapCacheEntry('jane-doe.example', sample)
    const row = db.default.prepare('SELECT domain FROM domain_rdap_cache').get() as { domain: string }
    expect(row.domain).toMatch(/^[0-9a-f]{64}$/)
  })

  it('serializes and deserializes structured rdap_data accurately', async () => {
    await db.setDomainRdapCacheEntry('example.com', sample)
    const got = (await db.getDomainRdapCacheEntry('example.com'))?.data
    expect(got).toEqual(sample)
    expect(got?.status).toEqual(['client transfer prohibited'])
    expect(got?.dnssec).toBe(true)
  })
})

describe('domain_rdap_cache stats and purging', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => { db = await getDb() })

  it('reports zeros on an empty cache', async () => {
    const s = await db.getDomainRdapCacheStats()
    expect(s.total).toBe(0)
    expect(s.hits).toBe(0)
    expect(s.misses).toBe(0)
    expect(s.oldest_at).toBeNull()
    expect(s.newest_at).toBeNull()
    expect(s.hit_ttl_days).toBe(14)
    expect(s.miss_ttl_days).toBe(1)
  })

  it('counts hits vs misses separately', async () => {
    await db.setDomainRdapCacheEntry('a.example', sample)
    await db.setDomainRdapCacheEntry('b.example', sample)
    await db.setDomainRdapCacheEntry('c.example', null)
    const s = await db.getDomainRdapCacheStats()
    expect(s.total).toBe(3)
    expect(s.hits).toBe(2)
    expect(s.misses).toBe(1)
    expect(s.oldest_at).not.toBeNull()
    expect(s.newest_at).not.toBeNull()
  })

  it('purgeDomainRdapCache deletes every row and returns the count', async () => {
    await db.setDomainRdapCacheEntry('a.example', sample)
    await db.setDomainRdapCacheEntry('b.example', null)
    const deleted = await db.purgeDomainRdapCache()
    expect(deleted).toBe(2)
    expect((await db.getDomainRdapCacheStats()).total).toBe(0)
  })

  it('purgeDomainRdapCacheMisses deletes only null rows', async () => {
    await db.setDomainRdapCacheEntry('hit-a.example', sample)
    await db.setDomainRdapCacheEntry('miss-a.example', null)
    await db.setDomainRdapCacheEntry('miss-b.example', null)
    const deleted = await db.purgeDomainRdapCacheMisses()
    expect(deleted).toBe(2)
    const s = await db.getDomainRdapCacheStats()
    expect(s.total).toBe(1)
    expect(s.hits).toBe(1)
    expect(s.misses).toBe(0)
  })
})
