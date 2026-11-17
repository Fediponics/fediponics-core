import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function load() {
  vi.resetModules()
  const db = await import('./db/index.js')
  const { runRetentionSweep } = await import('./retention-sweep.js')
  return { db, rawDb: db.default, runRetentionSweep }
}

describe('runRetentionSweep', () => {
  let env: Awaited<ReturnType<typeof load>>
  beforeEach(async () => { env = await load() })

  const count = (table: string) => (env.rawDb.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c
  const expire = (table: string) =>
    env.rawDb.prepare(`UPDATE ${table} SET last_used_at = ?`).run(Math.floor(Date.now() / 1000) - 30 * 86400)

  it('deletes expired reputation cache rows without any new write', async () => {
    await env.db.setIpqsCacheEntry('ip', '203.0.113.7', { fraud_score: 1 })
    await env.db.setSfsCacheEntry('a@example.com', 3)
    expire('ipqs_cache'); expire('sfs_cache')

    await env.runRetentionSweep()

    expect(count('ipqs_cache')).toBe(0)
    expect(count('sfs_cache')).toBe(0)
  })

  it('deletes expired domain registration cache rows', async () => {
    await env.db.setDomainRdapCacheEntry('example.com', null)
    env.rawDb.prepare('UPDATE domain_rdap_cache SET fetched_at = ?').run(Math.floor(Date.now() / 1000) - 30 * 86400)

    await env.runRetentionSweep()

    expect(count('domain_rdap_cache')).toBe(0)
  })

  it('deletes expired sessions', async () => {
    const instanceId = env.db.newId()
    env.rawDb.prepare("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, 'https://s.example', 'c', 's')").run(instanceId)
    const tokenId = env.db.newId()
    env.rawDb.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, 't', 'Bearer', 'read')").run(tokenId, instanceId)
    await env.db.createSession(tokenId)
    await env.db.createSession(tokenId)
    env.rawDb.prepare('UPDATE sessions SET last_used_at = ?').run(Math.floor(Date.now() / 1000) - 40 * 86400)

    await env.runRetentionSweep()

    expect(count('sessions')).toBe(1)
  })

  it('keeps rows that have not expired', async () => {
    await env.db.setIpqsCacheEntry('ip', '203.0.113.7', { fraud_score: 1 })
    await env.db.setSfsCacheEntry('a@example.com', 3)

    await env.runRetentionSweep()

    expect(count('ipqs_cache')).toBe(1)
    expect(count('sfs_cache')).toBe(1)
  })

  it('runs extra tasks, and one failing does not stop the others', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = vi.fn().mockRejectedValue(new Error('boom'))
    const after = vi.fn().mockResolvedValue(undefined)

    await env.runRetentionSweep([failing, after])

    expect(failing).toHaveBeenCalledOnce()
    expect(after).toHaveBeenCalledOnce()
  })
})
