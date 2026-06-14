import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('sessions', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let tokenId: number

  beforeEach(async () => {
    db = await getDb()
    const rawDb = (await import('./index.js')).default
    const inst = rawDb.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run('https://sess.social', 'cid2', 'csec2')
    const tok = rawDb.prepare(
      'INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)'
    ).run(inst.lastInsertRowid, 'tok123', 'Bearer', 'read')
    tokenId = tok.lastInsertRowid as number
  })

  it('creates a session and retrieves it', () => {
    const sessionId = db.createSession(tokenId)
    const session = db.getSessionById(sessionId)
    expect(session).not.toBeNull()
    expect(session!.token.access_token).toBe('tok123')
    expect(session!.instance.instance_url).toBe('https://sess.social')
  })

  it('returns null for unknown session id', () => {
    expect(db.getSessionById('no-such-session')).toBeNull()
  })

it('deleteToken removes the token and any sessions referencing it', async () => {
    const sessionA = db.createSession(tokenId)
    const sessionB = db.createSession(tokenId)
    db.deleteToken(tokenId)
    expect(db.getSessionById(sessionA)).toBeNull()
    expect(db.getSessionById(sessionB)).toBeNull()
    const rawDb = (await import('./index.js')).default
    const tokenRow = rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenId)
    expect(tokenRow).toBeUndefined()
  })
})

describe('setTokenColor ownership', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let userA: number
  let userB: number
  let tokenA: number
  let tokenB: number

  beforeEach(async () => {
    db = await getDb()
    const rawDb = (await import('./index.js')).default
    const inst = rawDb.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run('https://color.social', 'cid_color', 'csec_color')
    const instanceId = inst.lastInsertRowid as number
    userA = rawDb.prepare('INSERT INTO app_users DEFAULT VALUES').run().lastInsertRowid as number
    userB = rawDb.prepare('INSERT INTO app_users DEFAULT VALUES').run().lastInsertRowid as number
    tokenA = rawDb.prepare(
      'INSERT INTO tokens (instance_id, access_token, token_type, scope, app_user_id) VALUES (?, ?, ?, ?, ?)'
    ).run(instanceId, 'tokA', 'Bearer', 'read', userA).lastInsertRowid as number
    tokenB = rawDb.prepare(
      'INSERT INTO tokens (instance_id, access_token, token_type, scope, app_user_id) VALUES (?, ?, ?, ?, ?)'
    ).run(instanceId, 'tokB', 'Bearer', 'read', userB).lastInsertRowid as number
  })

  it('updates the color when the caller owns the token', async () => {
    expect(db.setTokenColor(tokenA, userA, '#abcdef')).toBe(true)
    const rawDb = (await import('./index.js')).default
    const row = rawDb.prepare('SELECT color FROM tokens WHERE id = ?').get(tokenA) as { color: string | null }
    expect(row.color).toBe('#abcdef')
  })

  it('returns false and does not touch the row when the caller does not own the token', async () => {
    // Seed user B's token with a known color so we can prove user A's call left it alone.
    const rawDb = (await import('./index.js')).default
    rawDb.prepare('UPDATE tokens SET color = ? WHERE id = ?').run('#111111', tokenB)

    expect(db.setTokenColor(tokenB, userA, '#abcdef')).toBe(false)

    const row = rawDb.prepare('SELECT color FROM tokens WHERE id = ?').get(tokenB) as { color: string | null }
    expect(row.color).toBe('#111111')
  })

  it('accepts null to clear a stored color', async () => {
    const rawDb = (await import('./index.js')).default
    rawDb.prepare('UPDATE tokens SET color = ? WHERE id = ?').run('#abcdef', tokenA)
    expect(db.setTokenColor(tokenA, userA, null)).toBe(true)
    const row = rawDb.prepare('SELECT color FROM tokens WHERE id = ?').get(tokenA) as { color: string | null }
    expect(row.color).toBeNull()
  })

  it('returns false for a non-existent token id', () => {
    expect(db.setTokenColor(999999, userA, '#abcdef')).toBe(false)
  })
})

describe('orphan tokens', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: number

  // Insert a token under the test instance and (optionally) attach a session
  // whose last_used_at can be backdated to simulate expiry. Returns the token id.
  function addToken(rawDb: ReturnType<typeof Object>, opts: { sessionAgeSeconds?: number | null } = {}) {
    const tok = (rawDb as { prepare: (sql: string) => { run: (...args: unknown[]) => { lastInsertRowid: number | bigint } } }).prepare(
      'INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)'
    ).run(instanceId, `tok-${Math.random()}`, 'Bearer', 'read')
    const id = tok.lastInsertRowid as number
    if (opts.sessionAgeSeconds !== undefined && opts.sessionAgeSeconds !== null) {
      const lastUsedAt = Math.floor(Date.now() / 1000) - opts.sessionAgeSeconds
      ;(rawDb as { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } }).prepare(
        'INSERT INTO sessions (id, token_id, last_used_at) VALUES (?, ?, ?)'
      ).run(`sess-${id}`, id, lastUsedAt)
    }
    return id
  }

  beforeEach(async () => {
    db = await getDb()
    const rawDb = (await import('./index.js')).default
    const inst = rawDb.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run('https://orphan.social', 'cid3', 'csec3')
    instanceId = inst.lastInsertRowid as number
  })

  it('returns 0 when no tokens exist for the instance', () => {
    expect(db.countOrphanTokensForInstance(instanceId)).toBe(0)
  })

  it('counts a token with no session at all as an orphan', async () => {
    const rawDb = (await import('./index.js')).default
    addToken(rawDb)
    expect(db.countOrphanTokensForInstance(instanceId)).toBe(1)
  })

  it('counts a token whose session expired (older than 30 days) as an orphan', async () => {
    const rawDb = (await import('./index.js')).default
    const THIRTY_DAYS_PLUS = 30 * 24 * 60 * 60 + 60
    addToken(rawDb, { sessionAgeSeconds: THIRTY_DAYS_PLUS })
    expect(db.countOrphanTokensForInstance(instanceId)).toBe(1)
  })

  it('does NOT count a token with an active session as an orphan', async () => {
    const rawDb = (await import('./index.js')).default
    addToken(rawDb, { sessionAgeSeconds: 60 })
    expect(db.countOrphanTokensForInstance(instanceId)).toBe(0)
  })

  it('clearOrphanTokensForInstance deletes only orphans, returns the count removed', async () => {
    const rawDb = (await import('./index.js')).default
    const live = addToken(rawDb, { sessionAgeSeconds: 60 })
    const stale = addToken(rawDb, { sessionAgeSeconds: 30 * 24 * 60 * 60 + 60 })
    const noSession = addToken(rawDb)

    const removed = db.clearOrphanTokensForInstance(instanceId)
    expect(removed).toBe(2)

    const remaining = rawDb.prepare('SELECT id FROM tokens WHERE instance_id = ?').all(instanceId) as Array<{ id: number }>
    expect(remaining.map(r => r.id).sort()).toEqual([live].sort())
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(stale)).toBeUndefined()
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(noSession)).toBeUndefined()
  })

  it('clearOrphanTokensForInstance respects exceptTokenId (never deletes the caller\'s own token)', async () => {
    const rawDb = (await import('./index.js')).default
    const noSession = addToken(rawDb)
    const removed = db.clearOrphanTokensForInstance(instanceId, noSession)
    expect(removed).toBe(0)
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(noSession)).toBeDefined()
  })

  it('clearOrphanTokensForInstance is idempotent — second call removes nothing', async () => {
    const rawDb = (await import('./index.js')).default
    addToken(rawDb)
    addToken(rawDb)
    expect(db.clearOrphanTokensForInstance(instanceId)).toBe(2)
    expect(db.clearOrphanTokensForInstance(instanceId)).toBe(0)
  })

  it('count and clear are scoped to the named instance and never touch tokens from another instance', async () => {
    const rawDb = (await import('./index.js')).default
    // Token on the test instance (orphan: no session)
    const ourOrphan = addToken(rawDb)

    // Set up a second instance with its own orphan token. If the helper ever
    // drops the instance_id filter, this token gets miscounted or wrongly deleted.
    const otherInstance = rawDb.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run('https://other.social', 'cid4', 'csec4')
    const otherInstanceId = otherInstance.lastInsertRowid as number
    const otherOrphan = rawDb.prepare(
      'INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)'
    ).run(otherInstanceId, 'tok-other', 'Bearer', 'read').lastInsertRowid as number

    // Count for our instance sees only our orphan
    expect(db.countOrphanTokensForInstance(instanceId)).toBe(1)
    expect(db.countOrphanTokensForInstance(otherInstanceId)).toBe(1)

    // Clearing our instance must not touch the other instance's token
    expect(db.clearOrphanTokensForInstance(instanceId)).toBe(1)
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(ourOrphan)).toBeUndefined()
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(otherOrphan)).toBeDefined()
    expect(db.countOrphanTokensForInstance(otherInstanceId)).toBe(1)
  })
})
