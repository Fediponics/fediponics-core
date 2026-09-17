import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('onboarding signup queue', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string

  beforeEach(async () => {
    db = await getDb()
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://a.test', 'cid', 'csec')
    instanceId = r
  })

  function makeOtherInstance(): string {
    const r = globalThis.crypto.randomUUID();
    db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://b.test', 'cid', 'csec')
    return r
  }

  describe('enqueueOnboardingSignup / getSignupQueueForInstance', () => {
    it('inserts a new entry and returns true', () => {
      const inserted = db.enqueueOnboardingSignup(instanceId, {
        accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 1000, discoveredVia: 'webhook',
      })
      expect(inserted).toBe(true)

      const queue = db.getSignupQueueForInstance(instanceId)
      expect(queue).toHaveLength(1)
      expect(queue[0]).toMatchObject({
        instance_id: instanceId, account_id: 'acct-1', account_username: 'alice',
        account_created_at: 1000, discovered_via: 'webhook',
      })
    })

    it('a duplicate (instance_id, account_id) is a no-op and keeps the original discovered_via', () => {
      db.enqueueOnboardingSignup(instanceId, {
        accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 1000, discoveredVia: 'webhook',
      })
      const second = db.enqueueOnboardingSignup(instanceId, {
        accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 1000, discoveredVia: 'reconciliation',
      })
      expect(second).toBe(false)

      const queue = db.getSignupQueueForInstance(instanceId)
      expect(queue).toHaveLength(1)
      expect(queue[0].discovered_via).toBe('webhook')
    })

    it('orders by account_created_at descending', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'old', accountUsername: 'old', accountCreatedAt: 100, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'new', accountUsername: 'new', accountCreatedAt: 300, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'mid', accountUsername: 'mid', accountCreatedAt: 200, discoveredVia: 'webhook' })

      expect(db.getSignupQueueForInstance(instanceId).map((e) => e.account_id)).toEqual(['new', 'mid', 'old'])
    })

    it('is scoped per instance', () => {
      const other = makeOtherInstance()
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 1000, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(other, { accountId: 'acct-2', accountUsername: 'bob', accountCreatedAt: 1000, discoveredVia: 'webhook' })

      expect(db.getSignupQueueForInstance(instanceId).map((e) => e.account_id)).toEqual(['acct-1'])
      expect(db.getSignupQueueForInstance(other).map((e) => e.account_id)).toEqual(['acct-2'])
    })

    // Regression guard: account_id/account_username/account_created_at are
    // all NOT NULL, and ON CONFLICT (instance_id, account_id) DO NOTHING
    // (unlike the old INSERT OR IGNORE it replaced) doesn't suppress a NOT
    // NULL violation on any of them. A caller passing missing/invalid
    // fields (e.g. from an unchecked cast on external API data) must get a
    // clean `false` back, not an uncaught constraint-violation exception.
    it('refuses to insert and returns false for missing/invalid fields, without throwing', () => {
      expect(() => db.enqueueOnboardingSignup(instanceId, {
        accountId: '', accountUsername: 'alice', accountCreatedAt: 1000, discoveredVia: 'webhook',
      })).not.toThrow()
      expect(db.enqueueOnboardingSignup(instanceId, {
        accountId: 'acct-1', accountUsername: '', accountCreatedAt: 1000, discoveredVia: 'webhook',
      })).toBe(false)
      expect(db.enqueueOnboardingSignup(instanceId, {
        accountId: 'acct-2', accountUsername: 'bob', accountCreatedAt: NaN, discoveredVia: 'webhook',
      })).toBe(false)
      // discovered_via has a CHECK constraint too; TS enforces the literal
      // union at today's two call sites, but that's erased at runtime for
      // any caller constructing `fields` from external/deserialized data.
      const invalidFields = {
        accountId: 'acct-3', accountUsername: 'carol', accountCreatedAt: 1000,
        discoveredVia: 'not-a-real-method',
      } as unknown as Parameters<typeof db.enqueueOnboardingSignup>[1]
      expect(db.enqueueOnboardingSignup(instanceId, invalidFields)).toBe(false)

      expect(db.getSignupQueueForInstance(instanceId)).toHaveLength(0)
    })
  })

  describe('getClaimedSendKeysForInstance', () => {
    it('returns a Set of "postId:accountId" keys, scoped to the instance', async () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      const other = makeOtherInstance()
      const otherPost = db.createOnboardingPost(other, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })

      const noopSnapshot = { delayMinutes: 0, conditionMatch: 'all' as const, conditions: [], targetLocale: null, excludedLocales: [] }
      db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)
      db.claimOnboardingSend(otherPost.id, other, 'acct-2', 'bob', noopSnapshot)

      const keys = db.getClaimedSendKeysForInstance(instanceId)
      expect(keys).toEqual(new Set([`${post.id}:acct-1`]))
    })

    it('returns an empty Set when nothing has been claimed', () => {
      expect(db.getClaimedSendKeysForInstance(instanceId)).toEqual(new Set())
    })

    it('includes a claim even when status_id is still null (unlike getConfirmedSendKeysForInstance)', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      const noopSnapshot = { delayMinutes: 0, conditionMatch: 'all' as const, conditions: [], targetLocale: null, excludedLocales: [] }
      db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)

      expect(db.getClaimedSendKeysForInstance(instanceId)).toEqual(new Set([`${post.id}:acct-1`]))
    })
  })

  describe('getConfirmedSendKeysForInstance', () => {
    const noopSnapshot = { delayMinutes: 0, conditionMatch: 'all' as const, conditions: [], targetLocale: null, excludedLocales: [] }

    it('excludes a claim whose status_id is still null', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)

      expect(db.getConfirmedSendKeysForInstance(instanceId)).toEqual(new Set())
    })

    it('includes a claim once status_id is set', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      const rowId = db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)!
      db.setOnboardingSendStatusId(rowId, 'status-1', 1_700_000_000, null)

      expect(db.getConfirmedSendKeysForInstance(instanceId)).toEqual(new Set([`${post.id}:acct-1`]))
    })

    it('is scoped per instance', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      const rowId = db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)!
      db.setOnboardingSendStatusId(rowId, 'status-1', 1_700_000_000, null)

      const other = makeOtherInstance()
      const otherPost = db.createOnboardingPost(other, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      const otherRowId = db.claimOnboardingSend(otherPost.id, other, 'acct-2', 'bob', noopSnapshot)!
      db.setOnboardingSendStatusId(otherRowId, 'status-2', 1_700_000_000, null)

      expect(db.getConfirmedSendKeysForInstance(instanceId)).toEqual(new Set([`${post.id}:acct-1`]))
    })
  })

  describe('getSignupQueueForInstancePaginated', () => {
    it('returns total independently of limit, and paginates newest-first', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'a0', accountUsername: 'u0', accountCreatedAt: 100, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'u1', accountCreatedAt: 200, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'a2', accountUsername: 'u2', accountCreatedAt: 300, discoveredVia: 'webhook' })

      const page = db.getSignupQueueForInstancePaginated(instanceId, 2, 1)
      expect(page.total).toBe(3)
      expect(page.entries.map((e) => e.account_id)).toEqual(['a1', 'a0'])
    })

    it('is scoped per instance', () => {
      const other = makeOtherInstance()
      db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(other, { accountId: 'a2', accountUsername: 'bob', accountCreatedAt: 100, discoveredVia: 'webhook' })

      const page = db.getSignupQueueForInstancePaginated(instanceId, 50, 0)
      expect(page.total).toBe(1)
      expect(page.entries.map((e) => e.account_id)).toEqual(['a1'])
    })
  })

  describe('deleteOldSignupQueueEntries', () => {
    it('removes only entries older than the cutoff (by account_created_at)', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'old', accountUsername: 'old', accountCreatedAt: 100, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'new', accountUsername: 'new', accountCreatedAt: 500, discoveredVia: 'webhook' })

      db.deleteOldSignupQueueEntries(200)

      expect(db.getSignupQueueForInstance(instanceId).map((e) => e.account_id)).toEqual(['new'])
    })

    it('a boundary-equal account_created_at is not deleted (strict less-than)', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'boundary', accountUsername: 'x', accountCreatedAt: 200, discoveredVia: 'webhook' })

      db.deleteOldSignupQueueEntries(200)

      expect(db.getSignupQueueForInstance(instanceId)).toHaveLength(1)
    })
  })

  describe('setSignupSkipReason / getSignupQueueEntryById', () => {
    it('sets and clears the skip reason, readable via getSignupQueueEntryById', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      const id = db.getSignupQueueForInstance(instanceId)[0].id
      expect(db.getSignupQueueEntryById(id, instanceId)!.last_skip_reason).toBeNull()

      db.setSignupSkipReason(id, instanceId, 'Waiting: conditions not met')
      expect(db.getSignupQueueEntryById(id, instanceId)!.last_skip_reason).toBe('Waiting: conditions not met')

      db.setSignupSkipReason(id, instanceId, null)
      expect(db.getSignupQueueEntryById(id, instanceId)!.last_skip_reason).toBeNull()
    })

    it('getSignupQueueEntryById is scoped per instance', () => {
      const other = makeOtherInstance()
      db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      const id = db.getSignupQueueForInstance(instanceId)[0].id
      expect(db.getSignupQueueEntryById(id, other)).toBeNull()
    })
  })

  describe('setSignupConfirmedAtByAccount', () => {
    it('stamps by account id only while confirmed_at is null', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      db.setSignupConfirmedAtByAccount(instanceId, 'a1', 111)
      expect(db.getSignupQueueForInstance(instanceId)[0].confirmed_at).toBe(111)
      db.setSignupConfirmedAtByAccount(instanceId, 'a1', 999)
      expect(db.getSignupQueueForInstance(instanceId)[0].confirmed_at).toBe(111)
    })
  })

  describe('deleteStaleUnconfirmedSignups', () => {
    // discovered_at is set by the DEFAULT (unixepoch()), so drive it explicitly.
    function setDiscoveredAt(accountId: string, at: number) {
      db.default.prepare('UPDATE onboarding_signup_queue SET discovered_at = ? WHERE instance_id = ? AND account_id = ?').run(at, instanceId, accountId)
    }

    it('removes only never-confirmed entries older than the cutoff', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'stale', accountUsername: 'stale', accountCreatedAt: 100, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'recent', accountUsername: 'recent', accountCreatedAt: 100, discoveredVia: 'webhook' })
      setDiscoveredAt('stale', 100)
      setDiscoveredAt('recent', 500)

      db.deleteStaleUnconfirmedSignups(200)

      expect(db.getSignupQueueForInstance(instanceId).map((e) => e.account_id)).toEqual(['recent'])
    })

    it('keeps an old entry that has been observed confirmed (confirmed_at set)', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'confirmed-old', accountUsername: 'x', accountCreatedAt: 100, discoveredVia: 'webhook' })
      setDiscoveredAt('confirmed-old', 100)
      const id = db.getSignupQueueForInstance(instanceId)[0].id
      db.setSignupConfirmedAt(id, instanceId, 150)

      db.deleteStaleUnconfirmedSignups(200)

      expect(db.getSignupQueueForInstance(instanceId)).toHaveLength(1)
    })
  })

  describe('deleteCompletedSignupQueueEntries', () => {
    const noopSnapshot = { delayMinutes: 0, conditionMatch: 'all' as const, conditions: [], targetLocale: null, excludedLocales: [] }

    // A claim alone (no status_id) means "in flight or possibly failed", not
    // "sent" — most tests below confirm it via setOnboardingSendStatusId so
    // they're actually exercising the "done" case, not this one.
    function claimAndConfirm(postId: number, instId: string, accountId: string, username: string) {
      const rowId = db.claimOnboardingSend(postId, instId, accountId, username, noopSnapshot)!
      db.setOnboardingSendStatusId(rowId, `status-${postId}-${accountId}`, 1_700_000_000, null)
    }

    it('removes an entry once every enabled post has been confirmed sent to its account', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      claimAndConfirm(post.id, instanceId, 'acct-1', 'alice')

      db.deleteCompletedSignupQueueEntries()

      expect(db.getSignupQueueForInstance(instanceId)).toEqual([])
    })

    it('keeps an entry whose only claim has not been confirmed sent yet (status_id still null)', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      // Claimed but never confirmed — e.g. postStatus crashed or timed out
      // ambiguously, or the send just hasn't completed yet this tick.
      db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)

      db.deleteCompletedSignupQueueEntries()

      expect(db.getSignupQueueForInstance(instanceId)).toHaveLength(1)
    })

    it('keeps an entry with at least one enabled post still unclaimed', () => {
      const postA = db.createOnboardingPost(instanceId, { template: 'A', visibility: 'public', delayMinutes: 0, enabled: true })
      db.createOnboardingPost(instanceId, { template: 'B', visibility: 'public', delayMinutes: 0, enabled: true })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      claimAndConfirm(postA.id, instanceId, 'acct-1', 'alice')

      db.deleteCompletedSignupQueueEntries()

      expect(db.getSignupQueueForInstance(instanceId)).toHaveLength(1)
    })

    it('keeps an entry when the instance has no enabled posts at all', () => {
      db.createOnboardingPost(instanceId, { template: 'Draft', visibility: 'public', delayMinutes: 0, enabled: false, isDraft: true })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })

      db.deleteCompletedSignupQueueEntries()

      expect(db.getSignupQueueForInstance(instanceId)).toHaveLength(1)
    })

    it('ignores a disabled post when deciding completeness', () => {
      const enabledPost = db.createOnboardingPost(instanceId, { template: 'A', visibility: 'public', delayMinutes: 0, enabled: true })
      db.createOnboardingPost(instanceId, { template: 'B', visibility: 'public', delayMinutes: 0, enabled: false })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      claimAndConfirm(enabledPost.id, instanceId, 'acct-1', 'alice')

      db.deleteCompletedSignupQueueEntries()

      expect(db.getSignupQueueForInstance(instanceId)).toEqual([])
    })

    it('does not remove a different account still waiting on the same instance', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'done-acct', accountUsername: 'done', accountCreatedAt: 100, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'pending-acct', accountUsername: 'pending', accountCreatedAt: 100, discoveredVia: 'webhook' })
      claimAndConfirm(post.id, instanceId, 'done-acct', 'done')

      db.deleteCompletedSignupQueueEntries()

      expect(db.getSignupQueueForInstance(instanceId).map((e) => e.account_id)).toEqual(['pending-acct'])
    })

    it('is scoped correctly across instances', () => {
      const other = makeOtherInstance()
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      claimAndConfirm(post.id, instanceId, 'acct-1', 'alice')
      // Same account id on a different instance, with no posts configured there at all — must survive.
      db.enqueueOnboardingSignup(other, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })

      db.deleteCompletedSignupQueueEntries()

      expect(db.getSignupQueueForInstance(instanceId)).toEqual([])
      expect(db.getSignupQueueForInstance(other)).toHaveLength(1)
    })
  })

  describe('setSignupConfirmedAt', () => {
    it('is null on a fresh entry and stamps the given time', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      const id = db.getSignupQueueForInstance(instanceId)[0].id
      expect(db.getSignupQueueForInstance(instanceId)[0].confirmed_at).toBeNull()

      db.setSignupConfirmedAt(id, instanceId, 12345)

      expect(db.getSignupQueueForInstance(instanceId)[0].confirmed_at).toBe(12345)
    })

    it('does not overwrite an already-set confirmed_at (anchor never moves forward)', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      const id = db.getSignupQueueForInstance(instanceId)[0].id
      db.setSignupConfirmedAt(id, instanceId, 12345)

      db.setSignupConfirmedAt(id, instanceId, 99999)

      expect(db.getSignupQueueForInstance(instanceId)[0].confirmed_at).toBe(12345)
    })

    it('is scoped by instance (a wrong instanceId is a no-op)', () => {
      const other = makeOtherInstance()
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      const id = db.getSignupQueueForInstance(instanceId)[0].id

      db.setSignupConfirmedAt(id, other, 12345)

      expect(db.getSignupQueueForInstance(instanceId)[0].confirmed_at).toBeNull()
    })
  })

  describe('deleteSignupQueueEntriesForAccount', () => {
    it('removes the account\'s entry and returns the row count', () => {
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-2', accountUsername: 'bob', accountCreatedAt: 100, discoveredVia: 'webhook' })

      const removed = db.deleteSignupQueueEntriesForAccount(instanceId, 'acct-1')

      expect(removed).toBe(1)
      expect(db.getSignupQueueForInstance(instanceId).map((e) => e.account_id)).toEqual(['acct-2'])
    })

    it('returns 0 when the account is not queued', () => {
      expect(db.deleteSignupQueueEntriesForAccount(instanceId, 'nope')).toBe(0)
    })

    it('is scoped per instance (same account id on another instance survives)', () => {
      const other = makeOtherInstance()
      db.enqueueOnboardingSignup(instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      db.enqueueOnboardingSignup(other, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })

      db.deleteSignupQueueEntriesForAccount(instanceId, 'acct-1')

      expect(db.getSignupQueueForInstance(instanceId)).toEqual([])
      expect(db.getSignupQueueForInstance(other)).toHaveLength(1)
    })
  })
})
