import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('sessions', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let tokenId: string

  beforeEach(async () => {
    db = await getDb()
    const rawDb = db.default
    const instanceId = db.newId()
    rawDb.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://sess.social', 'cid2', 'csec2')
    tokenId = db.newId()
    rawDb.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)'
    ).run(tokenId, instanceId, 'tok123', 'Bearer', 'read')
  })

  describe('pruneExpiredSessions', () => {
    const DAY = 86400
    const now = () => Math.floor(Date.now() / 1000)
    const sessionAged = async (token: string, daysAgo: number) => {
      const id = await db.createSession(token)
      db.default.prepare('UPDATE sessions SET last_used_at = ? WHERE id = ?').run(now() - daysAgo * DAY, db.hashSessionId(id))
      return id
    }
    const remaining = () => (db.default.prepare('SELECT id FROM sessions').all() as { id: string }[]).map(r => r.id)

    it('deletes expired sessions but keeps each token\'s most recent one', async () => {
      const live = await sessionAged(tokenId, 1)
      await sessionAged(tokenId, 40)
      await sessionAged(tokenId, 60)
      await db.pruneExpiredSessions()
      expect(remaining()).toEqual([db.hashSessionId(live)])
    })

    it('keeps the most recent session of a token whose sessions have all expired', async () => {
      const latest = await sessionAged(tokenId, 35)
      await sessionAged(tokenId, 90)
      await db.pruneExpiredSessions()
      expect(remaining()).toEqual([db.hashSessionId(latest)])
    })

    it('keeps exactly one of two expired sessions last used at the same moment', async () => {
      await sessionAged(tokenId, 40)
      await sessionAged(tokenId, 40)
      await db.pruneExpiredSessions()
      expect(remaining()).toHaveLength(1)
    })

    it('leaves every live session alone, and other tokens\' sessions to themselves', async () => {
      const otherToken = db.newId()
      db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope) SELECT ?, instance_id, 't2', 'Bearer', 'read' FROM tokens WHERE id = ?")
        .run(otherToken, tokenId)
      const a = await sessionAged(tokenId, 1)
      const b = await sessionAged(tokenId, 29)
      const other = await sessionAged(otherToken, 50)
      await db.pruneExpiredSessions()
      expect(remaining().sort()).toEqual([a, b, other].map(db.hashSessionId).sort())
    })
  })

  it('getSessionById refuses a session whose user is blocked on that instance', async () => {
    const rawDb = db.default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('mallory', tokenId)
    const sessionId = await db.createSession(tokenId)
    expect(await db.getSessionById(sessionId)).not.toBeNull()

    rawDb.prepare('INSERT INTO blocked_app_users (id, username, instance_url, created_at) VALUES (?, ?, ?, ?)')
      .run('b1', 'mallory', 'https://sess.social', 0)
    expect(await db.getSessionById(sessionId)).toBeNull()
    expect(await db.isAppUserBlocked('mallory', 'https://sess.social')).toBe(true)
    expect(await db.isAppUserBlocked(null, 'https://sess.social')).toBe(false)
  })

  it('isSessionLive reports live, deleted and expired sessions without touching last_used_at', async () => {
    const sessionId = await db.createSession(tokenId)
    const stored = db.hashSessionId(sessionId)
    const rawDb = db.default
    rawDb.prepare('UPDATE sessions SET last_used_at = ? WHERE id = ?').run(Math.floor(Date.now() / 1000) - 7200, stored)

    expect(await db.isSessionLive(sessionId)).toBe(true)
    // Polling liveness must not count as use.
    const after = rawDb.prepare('SELECT last_used_at FROM sessions WHERE id = ?').get(stored) as { last_used_at: number }
    expect(after.last_used_at).toBeLessThan(Math.floor(Date.now() / 1000) - 3600)

    rawDb.prepare('UPDATE sessions SET last_used_at = 0 WHERE id = ?').run(stored)
    expect(await db.isSessionLive(sessionId)).toBe(false)

    await db.deleteSessionById(sessionId, 'test', 'test')
    expect(await db.isSessionLive(sessionId)).toBe(false)
    expect(await db.isSessionLive('never-issued')).toBe(false)
  })

  it('creates a session and retrieves it', async () => {
    const sessionId = await db.createSession(tokenId)
    const session = await db.getSessionById(sessionId)
    expect(session).not.toBeNull()
    expect(session!.token.access_token).toBe('tok123')
    expect(session!.instance.instance_url).toBe('https://sess.social')
  })

  it('returns null for unknown session id', async () => {
    expect(await db.getSessionById('no-such-session')).toBeNull()
  })

  it('stores only a hash of the session id, which does not itself work as a session', async () => {
    const sessionId = await db.createSession(tokenId)
    const stored = db.default.prepare('SELECT id FROM sessions WHERE token_id = ?').all(tokenId) as { id: string }[]
    expect(stored.map(r => r.id)).toEqual([crypto.createHash('sha256').update(sessionId).digest('hex')])
    // A leaked DB row can't be replayed as a cookie.
    expect(await db.getSessionById(stored[0].id)).toBeNull()
  })

  it('deleteSessionById removes the session for a cookie value', async () => {
    const sessionId = await db.createSession(tokenId)
    await db.deleteSessionById(sessionId, 'test', 'test')
    expect(await db.getSessionById(sessionId)).toBeNull()
  })

  it('migration 009 rehashes existing raw session ids so current cookies keep working', async () => {
    const { migration } = await import('./migrations/009-hash-session-ids.js')
    const rawId = crypto.randomUUID()
    db.default.prepare('INSERT INTO sessions (id, token_id, last_used_at) VALUES (?, ?, unixepoch())').run(rawId, tokenId)
    const up = migration.up as (d: typeof db.default) => void
    up(db.default)
    expect(await db.getSessionById(rawId)).not.toBeNull()
  })

it('signOutToken erases the token, display name and role, keeps the row and username, and removes its sessions', async () => {
    const rawDb = (await import('./index.js')).default
    rawDb.prepare("UPDATE tokens SET username = 'alice', display_name = 'Alice', role = 'Admin', is_instance_admin = 1 WHERE id = ?").run(tokenId)
    const sessionA = await db.createSession(tokenId)
    const sessionB = await db.createSession(tokenId)
    db.signOutToken(tokenId)
    expect(await db.getSessionById(sessionA)).toBeNull()
    expect(await db.getSessionById(sessionB)).toBeNull()
    expect(rawDb.prepare('SELECT access_token, username, display_name, role, is_instance_admin FROM tokens WHERE id = ?').get(tokenId))
      .toEqual({ access_token: db.ERASED_CREDENTIAL, username: 'alice', display_name: null, role: null, is_instance_admin: null })
  })
})

describe('setTokenColor ownership', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let userA: string
  let userB: string
  let tokenA: string
  let tokenB: string

  beforeEach(async () => {
    db = await getDb()
    const { default: rawDb, newId } = await import('./index.js')
    const instanceId = newId()
    rawDb.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://color.social', 'cid_color', 'csec_color')
    userA = newId(); rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(userA)
    userB = newId(); rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(userB)
    tokenA = newId()
    rawDb.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, app_user_id) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(tokenA, instanceId, 'tokA', 'Bearer', 'read', userA)
    tokenB = newId()
    rawDb.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, app_user_id) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(tokenB, instanceId, 'tokB', 'Bearer', 'read', userB)
  })

  it('updates the color when the caller owns the token', async () => {
    expect(await db.setTokenColor(tokenA, userA, '#abcdef')).toBe(true)
    const rawDb = (await import('./index.js')).default
    const row = rawDb.prepare('SELECT color FROM tokens WHERE id = ?').get(tokenA) as { color: string | null }
    expect(row.color).toBe('#abcdef')
  })

  it('returns false and does not touch the row when the caller does not own the token', async () => {
    // Seed user B's token with a known color so we can prove user A's call left it alone.
    const rawDb = (await import('./index.js')).default
    rawDb.prepare('UPDATE tokens SET color = ? WHERE id = ?').run('#111111', tokenB)

    expect(await db.setTokenColor(tokenB, userA, '#abcdef')).toBe(false)

    const row = rawDb.prepare('SELECT color FROM tokens WHERE id = ?').get(tokenB) as { color: string | null }
    expect(row.color).toBe('#111111')
  })

  it('accepts null to clear a stored color', async () => {
    const rawDb = (await import('./index.js')).default
    rawDb.prepare('UPDATE tokens SET color = ? WHERE id = ?').run('#abcdef', tokenA)
    expect(await db.setTokenColor(tokenA, userA, null)).toBe(true)
    const row = rawDb.prepare('SELECT color FROM tokens WHERE id = ?').get(tokenA) as { color: string | null }
    expect(row.color).toBeNull()
  })

  it('returns false for a non-existent token id', async () => {
    expect(await db.setTokenColor('no-such-token', userA, '#abcdef')).toBe(false)
  })
})

describe('orphan tokens', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string

  // Insert a token under the test instance and (optionally) attach a session
  // whose last_used_at can be backdated to simulate expiry. Returns the token id.
  function addToken(rawDb: ReturnType<typeof Object>, opts: { sessionAgeSeconds?: number | null } = {}) {
    const id = crypto.randomUUID()
    ;(rawDb as { prepare: (sql: string) => { run: (...args: unknown[]) => { lastInsertRowid: number | bigint } } }).prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)'
    ).run(id, instanceId, `tok-${Math.random()}`, 'Bearer', 'read')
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
    instanceId = crypto.randomUUID()
    rawDb.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://orphan.social', 'cid3', 'csec3')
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

  it('clearOrphanTokensForInstance erases only orphans, keeping their rows, and returns the count cleared', async () => {
    const rawDb = (await import('./index.js')).default
    const live = addToken(rawDb, { sessionAgeSeconds: 60 })
    const stale = addToken(rawDb, { sessionAgeSeconds: 30 * 24 * 60 * 60 + 60 })
    const noSession = addToken(rawDb)

    const removed = db.clearOrphanTokensForInstance(instanceId)
    expect(removed).toBe(2)

    const stored = rawDb.prepare("SELECT id FROM tokens WHERE instance_id = ? AND access_token != ''").pluck().all(instanceId)
    expect(stored).toEqual([live])
    const erased = rawDb.prepare("SELECT id FROM tokens WHERE instance_id = ? AND access_token = ''").pluck().all(instanceId) as string[]
    expect(erased.sort()).toEqual([stale, noSession].sort())
    expect(rawDb.prepare('SELECT id FROM sessions WHERE token_id = ?').get(stale)).toBeUndefined()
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
    const otherInstanceId = crypto.randomUUID()
    rawDb.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(otherInstanceId, 'https://other.social', 'cid4', 'csec4')
    const otherOrphan = crypto.randomUUID()
    rawDb.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)'
    ).run(otherOrphan, otherInstanceId, 'tok-other', 'Bearer', 'read')

    // Count for our instance sees only our orphan
    expect(db.countOrphanTokensForInstance(instanceId)).toBe(1)
    expect(db.countOrphanTokensForInstance(otherInstanceId)).toBe(1)

    // Clearing our instance must not touch the other instance's token
    expect(db.clearOrphanTokensForInstance(instanceId)).toBe(1)
    expect(rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(ourOrphan)).toBe('')
    expect(rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(otherOrphan)).toBe('tok-other')
    expect(db.countOrphanTokensForInstance(otherInstanceId)).toBe(1)
  })

  describe('browsers', () => {
    let db: Awaited<ReturnType<typeof getDb>>
    let tokenId: string
    beforeEach(async () => {
      db = await getDb()
      const instanceId = db.newId()
      db.default.prepare("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, 'https://sess.social', 'c', 's')").run(instanceId)
      tokenId = db.newId()
      db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, 'tok', 'Bearer', 'read')").run(tokenId, instanceId)
    })
    const owner = () => ({ app_user_id: null, token_id: tokenId })
    const live = async (id: string) => (await db.getSessionById(id)) != null

    it('keeps sessions made in the same browser together, and signs out only that browser', async () => {
      const phone = await db.createSession(tokenId)
      const phoneAgain = await db.createSession(tokenId, await db.getSessionBrowserId(phone))
      const desktop = await db.createSession(tokenId)

      expect(await db.endBrowserSessions((await db.getSessionBrowserId(phone))!, 'signed out', 'test'))
        .toEqual({ count: 2, tokenIds: [tokenId] })
      expect(await live(phone)).toBe(false)
      expect(await live(phoneAgain)).toBe(false)
      expect(await live(desktop)).toBe(true)
    })

    it('lists one entry per browser, this one first, and signs out another by its listed id', async () => {
      const desktop = await db.createSession(tokenId)
      const phone = await db.createSession(tokenId)

      const browsers = await db.listSignedInBrowsers(owner(), phone)
      expect(browsers.map(b => b.current)).toEqual([true, false])
      expect(browsers[0].instances).toEqual(['https://sess.social'])

      expect((await db.endOwnedBrowser(owner(), browsers[1].id, 'test')).count).toBe(1)
      expect(await live(desktop)).toBe(false)
      expect(await live(phone)).toBe(true)
    })

    it("won't sign out a browser belonging to someone else", async () => {
      const otherToken = db.newId()
      const instanceId = (db.default.prepare('SELECT instance_id FROM tokens WHERE id = ?').get(tokenId) as { instance_id: string }).instance_id
      db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, 'x', 'Bearer', 'read')").run(otherToken, instanceId)
      const theirs = await db.createSession(otherToken)
      const theirId = (await db.listSignedInBrowsers({ app_user_id: null, token_id: otherToken }, theirs))[0].id

      expect((await db.endOwnedBrowser(owner(), theirId, 'test')).count).toBe(0)
      expect(await live(theirs)).toBe(true)
    })

    it('counts a token as signed in on several browsers only across different browsers', async () => {
      const instanceId = (db.default.prepare('SELECT instance_id FROM tokens WHERE id = ?').get(tokenId) as { instance_id: string }).instance_id
      const first = await db.createSession(tokenId)
      await db.createSession(tokenId, await db.getSessionBrowserId(first))
      expect(db.tokensSignedInOnSeveralBrowsers(instanceId).has(tokenId)).toBe(false)
      await db.createSession(tokenId)
      expect(db.tokensSignedInOnSeveralBrowsers(instanceId).has(tokenId)).toBe(true)
    })

    it('says why a cookie no longer signs anyone in', async () => {
      const id = await db.createSession(tokenId)
      db.default.prepare('UPDATE sessions SET last_used_at = 0 WHERE id = ?').run(db.hashSessionId(id))
      expect(await db.deadSessionReason(id)).toBe('expired')
      expect(await db.deadSessionReason('never-issued')).toBe('gone')

      const blocked = await db.createSession(tokenId)
      db.default.prepare("UPDATE tokens SET username = 'mallory' WHERE id = ?").run(tokenId)
      db.default.prepare("INSERT INTO blocked_app_users (id, username, instance_url, created_at) VALUES ('b', 'mallory', 'https://sess.social', 0)").run()
      expect(await db.deadSessionReason(blocked)).toBe('blocked')
    })
  })
})
