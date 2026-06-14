import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('welcome-posts', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let rawDb: Awaited<ReturnType<typeof getDb>>['default']
  let instanceId: number

  beforeEach(async () => {
    db = await getDb()
    rawDb = db.default
    const r = rawDb.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run('https://wp.test', 'cid', 'csec')
    instanceId = r.lastInsertRowid as number
  })

  describe('claimWelcomePost', () => {
    it('returns a row id on first claim', () => {
      const id = db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      expect(typeof id).toBe('number')
      expect(id).toBeGreaterThan(0)
    })

    it('returns null when the same account is claimed again (INSERT OR IGNORE)', () => {
      db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      const second = db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      expect(second).toBeNull()
    })

    it('allows the same account on different instances', () => {
      const r2 = rawDb.prepare(
        'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
      ).run('https://other.test', 'cid2', 'csec2')
      const id1 = db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      const id2 = db.claimWelcomePost(r2.lastInsertRowid as number, 'acct-1', 'alice')
      expect(id1).not.toBeNull()
      expect(id2).not.toBeNull()
    })
  })

  describe('setWelcomePostStatusId', () => {
    it('sets status_id and posted_at on the row', () => {
      const id = db.claimWelcomePost(instanceId, 'acct-1', 'alice')!
      db.setWelcomePostStatusId(id, 'status-abc')
      const row = rawDb.prepare('SELECT status_id, posted_at FROM welcome_posts WHERE id = ?').get(id) as { status_id: string; posted_at: number }
      expect(row.status_id).toBe('status-abc')
      expect(row.posted_at).toBeGreaterThan(0)
    })
  })

  describe('getWelcomePostsToCheck', () => {
    it('returns empty when no posts exist', () => {
      expect(db.getWelcomePostsToCheck(instanceId)).toHaveLength(0)
    })

    it('returns posts that have been posted and have unset flags', () => {
      const id = db.claimWelcomePost(instanceId, 'acct-1', 'alice')!
      db.setWelcomePostStatusId(id, 'status-1')
      const posts = db.getWelcomePostsToCheck(instanceId)
      expect(posts).toHaveLength(1)
      expect(posts[0].account_id).toBe('acct-1')
    })

    it('excludes posts with no status_id (not yet posted)', () => {
      db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      expect(db.getWelcomePostsToCheck(instanceId)).toHaveLength(0)
    })

    it('excludes posts where all interaction flags are set', () => {
      const id = db.claimWelcomePost(instanceId, 'acct-1', 'alice')!
      db.setWelcomePostStatusId(id, 'status-1')
      db.updateWelcomePostCheck(id, { too_fast_reply: true, too_fast_fav: true, too_fast_boost: true })
      expect(db.getWelcomePostsToCheck(instanceId)).toHaveLength(0)
    })
  })

  describe('countActiveWelcomePosts', () => {
    it('returns 0 with no active posts', () => {
      expect(db.countActiveWelcomePosts(instanceId)).toBe(0)
    })

    it('counts only active (posted, recent, has unset flag) posts', () => {
      const id1 = db.claimWelcomePost(instanceId, 'acct-1', 'alice')!
      const id2 = db.claimWelcomePost(instanceId, 'acct-2', 'bob')!
      db.setWelcomePostStatusId(id1, 'status-1')
      db.setWelcomePostStatusId(id2, 'status-2')
      db.updateWelcomePostCheck(id2, { too_fast_reply: true, too_fast_fav: true, too_fast_boost: true })
      // id1 active, id2 all flags set (inactive)
      expect(db.countActiveWelcomePosts(instanceId)).toBe(1)
    })
  })

  describe('getWelcomePostsForAccounts', () => {
    it('returns empty map for empty accountIds', () => {
      expect(db.getWelcomePostsForAccounts(instanceId, [])).toEqual(new Map())
    })

    it('returns a map keyed by account_id', () => {
      db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      db.claimWelcomePost(instanceId, 'acct-2', 'bob')
      const map = db.getWelcomePostsForAccounts(instanceId, ['acct-1', 'acct-2', 'acct-99'])
      expect(map.has('acct-1')).toBe(true)
      expect(map.has('acct-2')).toBe(true)
      expect(map.has('acct-99')).toBe(false)
    })
  })

  describe('updateWelcomePostCheck', () => {
    it('updates only the specified flags', () => {
      const id = db.claimWelcomePost(instanceId, 'acct-1', 'alice')!
      db.updateWelcomePostCheck(id, { too_fast_reply: true })
      const row = rawDb.prepare('SELECT too_fast_reply, too_fast_fav, too_fast_boost FROM welcome_posts WHERE id = ?').get(id) as { too_fast_reply: number; too_fast_fav: number; too_fast_boost: number }
      expect(row.too_fast_reply).toBe(1)
      expect(row.too_fast_fav).toBe(0)
      expect(row.too_fast_boost).toBe(0)
    })

    it('sets replies_checked_at', () => {
      const id = db.claimWelcomePost(instanceId, 'acct-1', 'alice')!
      db.updateWelcomePostCheck(id, {})
      const row = rawDb.prepare('SELECT replies_checked_at FROM welcome_posts WHERE id = ?').get(id) as { replies_checked_at: number | null }
      expect(row.replies_checked_at).toBeGreaterThan(0)
    })
  })

  describe('deleteWelcomePostByAccount', () => {
    it('removes the row for the given account', () => {
      db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      db.deleteWelcomePostByAccount(instanceId, 'acct-1')
      expect(db.getWelcomePostsForAccounts(instanceId, ['acct-1']).has('acct-1')).toBe(false)
    })

    it('does not remove rows for other accounts', () => {
      db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      db.claimWelcomePost(instanceId, 'acct-2', 'bob')
      db.deleteWelcomePostByAccount(instanceId, 'acct-1')
      expect(db.getWelcomePostsForAccounts(instanceId, ['acct-2']).has('acct-2')).toBe(true)
    })
  })

  describe('deleteOldWelcomePosts', () => {
    it('deletes rows whose created_at is before the cutoff', () => {
      db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      // cutoff in the future deletes the just-inserted row
      db.deleteOldWelcomePosts(instanceId, Math.floor(Date.now() / 1000) + 60)
      expect(db.getWelcomePostsForAccounts(instanceId, ['acct-1']).has('acct-1')).toBe(false)
    })

    it('keeps rows whose created_at is after the cutoff', () => {
      db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      db.deleteOldWelcomePosts(instanceId, 0)
      expect(db.getWelcomePostsForAccounts(instanceId, ['acct-1']).has('acct-1')).toBe(true)
    })
  })

  describe('deleteStaleClaimedWelcomePosts', () => {
    it('deletes claimed-but-never-posted rows before the cutoff', () => {
      db.claimWelcomePost(instanceId, 'acct-1', 'alice')
      db.deleteStaleClaimedWelcomePosts(instanceId, Math.floor(Date.now() / 1000) + 60)
      expect(db.getWelcomePostsForAccounts(instanceId, ['acct-1']).has('acct-1')).toBe(false)
    })

    it('keeps rows that have a status_id even if old', () => {
      const id = db.claimWelcomePost(instanceId, 'acct-1', 'alice')!
      db.setWelcomePostStatusId(id, 'status-1')
      db.deleteStaleClaimedWelcomePosts(instanceId, Math.floor(Date.now() / 1000) + 60)
      expect(db.getWelcomePostsForAccounts(instanceId, ['acct-1']).has('acct-1')).toBe(true)
    })
  })
})
