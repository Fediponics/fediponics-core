import { beforeEach, describe, expect, it } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  const { vi } = await import('vitest')
  vi.resetModules()
  return import('./index.js')
}

describe('app settings', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => { db = await getDb() })

  it('returns null for unknown key', () => {
    expect(db.getAppSetting('nonexistent')).toBeNull()
  })

  it('stores and retrieves a value', () => {
    db.setAppSetting('foo', 'bar')
    expect(db.getAppSetting('foo')).toBe('bar')
  })

  it('overwrites an existing value', () => {
    db.setAppSetting('foo', 'first')
    db.setAppSetting('foo', 'second')
    expect(db.getAppSetting('foo')).toBe('second')
  })
})

describe('IPQS cache', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => { db = await getDb() })

  it('returns null on cache miss', async () => {
    expect(await db.getIpqsCacheEntry('email', 'nobody@example.com')).toBeNull()
  })

  it('stores and retrieves an email entry', async () => {
    const result = { fraud_score: 80, disposable: false, honeypot: true, spam_trap_score: 0, recent_abuse: false, leaked: false, valid: true }
    await db.setIpqsCacheEntry('email', 'bad@example.com', result)
    expect(await db.getIpqsCacheEntry('email', 'bad@example.com')).toEqual(result)
  })

  it('stores and retrieves an IP entry', async () => {
    const result = { fraud_score: 90, proxy: true, vpn: false, tor: false, bot_status: false, recent_abuse: true }
    await db.setIpqsCacheEntry('ip', '1.2.3.4', result)
    expect(await db.getIpqsCacheEntry('ip', '1.2.3.4')).toEqual(result)
  })

  it('email and ip namespaces are independent', async () => {
    await db.setIpqsCacheEntry('email', 'x', { a: 1 })
    expect(await db.getIpqsCacheEntry('ip', 'x')).toBeNull()
  })

  // Cache isolation between vendors: an IPQS result stored under the 'ip'
  // namespace must NOT be returned when the active vendor is AbuseIPDB
  // (which looks up under 'abuseipdb_ip'). Otherwise switching vendors
  // would surface stale data from the wrong source.
  it('ip and abuseipdb_ip namespaces are independent', async () => {
    const ipqs = { fraud_score: 90, proxy: true, vpn: false, tor: false, bot_status: true, recent_abuse: false }
    await db.setIpqsCacheEntry('ip', '1.2.3.4', ipqs)
    expect(await db.getIpqsCacheEntry('abuseipdb_ip', '1.2.3.4')).toBeNull()
    expect(await db.getIpqsCacheEntry('ip', '1.2.3.4')).toEqual(ipqs)
  })

  it('stores and retrieves an abuseipdb_ip entry', async () => {
    const abuse = { fraud_score: 87, proxy: false, vpn: false, tor: true, bot_status: false, recent_abuse: true, country_code: 'US' }
    await db.setIpqsCacheEntry('abuseipdb_ip', '1.2.3.4', abuse)
    expect(await db.getIpqsCacheEntry('abuseipdb_ip', '1.2.3.4')).toEqual(abuse)
  })

  it('overwrites an existing entry', async () => {
    await db.setIpqsCacheEntry('email', 'a@b.com', { fraud_score: 10 })
    await db.setIpqsCacheEntry('email', 'a@b.com', { fraud_score: 99 })
    const hit = await db.getIpqsCacheEntry<{ fraud_score: number }>('email', 'a@b.com')
    expect(hit?.fraud_score).toBe(99)
  })

  it('returns null for expired entries (TTL = 0 days)', async () => {
    // TTL 0 means last_used_at must be > unixepoch() - 0, i.e. in the future — immediately expired
    db.setAppSetting('ipqs_cache_ttl_days', '0')
    await db.setIpqsCacheEntry('email', 'old@example.com', { fraud_score: 50 })
    expect(await db.getIpqsCacheEntry('email', 'old@example.com')).toBeNull()
  })

  it('keeps row count at or below max_rows_per_type after pruning', async () => {
    db.setAppSetting('ipqs_cache_max_rows_per_type', '3')
    for (let i = 0; i < 6; i++) {
      await db.setIpqsCacheEntry('email', `user${i}@example.com`, { n: i })
    }
    const stats = await db.getIpqsCacheStats()
    expect(stats.email_count).toBeLessThanOrEqual(3)
  })

  it('does not evict ip entries when email cap is exceeded', async () => {
    db.setAppSetting('ipqs_cache_max_rows_per_type', '1')
    await db.setIpqsCacheEntry('ip', '10.0.0.1', { fraud_score: 5 })
    await db.setIpqsCacheEntry('email', 'a@example.com', { fraud_score: 1 })
    await db.setIpqsCacheEntry('email', 'b@example.com', { fraud_score: 2 })
    // IP entry should be unaffected by email cap eviction
    expect(await db.getIpqsCacheEntry('ip', '10.0.0.1')).not.toBeNull()
  })

  it('prunes abuseipdb_ip independently of ip and email caches', async () => {
    db.setAppSetting('ipqs_cache_max_rows_per_type', '1')
    await db.setIpqsCacheEntry('ip', '10.0.0.1', { fraud_score: 5 })
    await db.setIpqsCacheEntry('email', 'a@example.com', { fraud_score: 1 })
    await db.setIpqsCacheEntry('abuseipdb_ip', '10.0.0.2', { fraud_score: 7 })
    await db.setIpqsCacheEntry('abuseipdb_ip', '10.0.0.3', { fraud_score: 8 })
    // Each namespace caps at 1 independently — the ip and email entries survive
    expect(await db.getIpqsCacheEntry('ip', '10.0.0.1')).not.toBeNull()
    expect(await db.getIpqsCacheEntry('email', 'a@example.com')).not.toBeNull()
    expect((await db.getIpqsCacheStats()).abuseipdb_ip_count).toBeLessThanOrEqual(1)
  })

  it('purgeIpqsCache clears all entries', async () => {
    await db.setIpqsCacheEntry('email', 'a@b.com', { fraud_score: 1 })
    await db.setIpqsCacheEntry('ip', '1.2.3.4', { fraud_score: 2 })
    await db.purgeIpqsCache()
    expect(await db.getIpqsCacheEntry('email', 'a@b.com')).toBeNull()
    expect(await db.getIpqsCacheEntry('ip', '1.2.3.4')).toBeNull()
  })
})

describe('IPQS cache stats', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => { db = await getDb() })

  it('reports zero counts on empty cache', async () => {
    const stats = await db.getIpqsCacheStats()
    expect(stats.email_count).toBe(0)
    expect(stats.ip_count).toBe(0)
    expect(stats.abuseipdb_ip_count).toBe(0)
    expect(stats.email_oldest_at).toBeNull()
    expect(stats.ip_oldest_at).toBeNull()
    expect(stats.abuseipdb_ip_oldest_at).toBeNull()
    expect(stats.instances).toEqual([])
  })

  it('counts abuseipdb_ip entries separately and reports oldest_at', async () => {
    const before = Math.floor(Date.now() / 1000) - 1
    await db.setIpqsCacheEntry('abuseipdb_ip', '1.1.1.1', {})
    await db.setIpqsCacheEntry('abuseipdb_ip', '2.2.2.2', {})
    await db.setIpqsCacheEntry('ip', '3.3.3.3', {})
    const stats = await db.getIpqsCacheStats()
    expect(stats.abuseipdb_ip_count).toBe(2)
    expect(stats.ip_count).toBe(1)
    expect(stats.abuseipdb_ip_oldest_at).toBeGreaterThan(before)
  })

  it('counts entries by type correctly', async () => {
    await db.setIpqsCacheEntry('email', 'a@b.com', {})
    await db.setIpqsCacheEntry('email', 'c@d.com', {})
    await db.setIpqsCacheEntry('ip', '1.2.3.4', {})
    const stats = await db.getIpqsCacheStats()
    expect(stats.email_count).toBe(2)
    expect(stats.ip_count).toBe(1)
  })

  it('returns configured ttl_days and max_rows_per_type', async () => {
    db.setAppSetting('ipqs_cache_ttl_days', '7')
    db.setAppSetting('ipqs_cache_max_rows_per_type', '1000')
    const stats = await db.getIpqsCacheStats()
    expect(stats.ttl_days).toBe(7)
    expect(stats.max_rows_per_type).toBe(1000)
  })

  it('caps a stored ttl_days above 14', async () => {
    db.setAppSetting('ipqs_cache_ttl_days', '60')
    expect((await db.getIpqsCacheStats()).ttl_days).toBe(14)
  })

  it('returns default ttl_days and max_rows_per_type when not configured', async () => {
    const stats = await db.getIpqsCacheStats()
    expect(stats.ttl_days).toBe(db.IPQS_CACHE_DEFAULTS.ttl_days)
    expect(stats.max_rows_per_type).toBe(db.IPQS_CACHE_DEFAULTS.max_rows_per_type)
  })

  it('sets oldest_at to a recent timestamp after inserting an entry', async () => {
    const before = Math.floor(Date.now() / 1000) - 1
    await db.setIpqsCacheEntry('email', 'x@y.com', {})
    const stats = await db.getIpqsCacheStats()
    expect(stats.email_oldest_at).toBeGreaterThan(before)
  })

  it('reflects zero counts after purge', async () => {
    await db.setIpqsCacheEntry('email', 'a@b.com', {})
    await db.purgeIpqsCache()
    const stats = await db.getIpqsCacheStats()
    expect(stats.email_count).toBe(0)
    expect(stats.ip_count).toBe(0)
  })

  it('tracks which instance added each entry', async () => {
    await db.setIpqsCacheEntry('email', 'a@b.com', {}, 'https://mastodon.social')
    await db.setIpqsCacheEntry('email', 'c@d.com', {}, 'https://mastodon.social')
    await db.setIpqsCacheEntry('ip', '1.2.3.4', {}, 'https://other.example')
    const { instances } = await db.getIpqsCacheStats()
    const social = instances.find(i => i.instance_url === 'https://mastodon.social')
    const other = instances.find(i => i.instance_url === 'https://other.example')
    expect(social?.count).toBe(2)
    expect(other?.count).toBe(1)
  })

  it('groups entries with no instance_url as unknown', async () => {
    await db.setIpqsCacheEntry('email', 'a@b.com', {})
    const { instances } = await db.getIpqsCacheStats()
    expect(instances.some(i => i.instance_url === 'unknown')).toBe(true)
  })
})
