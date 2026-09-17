import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('scanner actions', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string

  beforeEach(async () => {
    db = await getDb()
    instanceId = globalThis.crypto.randomUUID()
    db.default.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://test.social', 'cid', 'csecret')
  })

  function makeInstance(url: string): string {
    const id = globalThis.crypto.randomUUID()
    db.default.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(id, url, 'cid', 'csecret')
    return id
  }

  describe('recordScannerAction', () => {
    it('records a suspended action with score and username', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      const { entries } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(entries).toHaveLength(1)
      expect(entries[0].account_id).toBe('acct-1')
      expect(entries[0].action).toBe('suspended')
      expect(entries[0].username).toBe('alice')
      expect(entries[0].score).toBe(95)
    })

    it('records a silenced action with null score', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'silenced', username: 'bob', score: null })
      const { entries } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].score).toBeNull()
    })

    it('records a frozen action with null username', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-3', action: 'frozen', username: null, score: 82 })
      const { entries } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].username).toBeNull()
    })

    it('round-trips structured dns data through SQLite', async () => {
      const dns = {
        domain: 'test.com',
        hasMx: true, delegatesToDisposable: false,
        records: [{ exchange: 'mx1.test.com', priority: 10, isDisposable: false }],
        spf: 'strict' as const, dmarc: 'strict' as const,
        rdap: {
          registration_date: '2024-01-01T00:00:00Z',
          expiration_date: '2025-01-01T00:00:00Z',
          last_changed_date: null,
          registrar: 'Test Registrar',
          status: ['ok'],
          dnssec: false,
        },
      }
      await db.recordScannerAction({ instanceId, accountId: 'acct-dns', action: 'silenced', username: 'dnsuser', score: 71, dns })
      const { entries } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].dns_data).toEqual(dns)
    })

    it('records the run trigger for a scanner-sourced action', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-trig', action: 'silenced', source: 'scanner', trigger: 'webhook', username: 'trig', score: 40 })
      const { entries } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].trigger).toBe('webhook')
    })

    it('stores trigger as null when omitted', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-notrig', action: 'silenced', username: 'notrig', score: 40 })
      const { entries } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].trigger).toBeNull()
    })

    it('stores dns_data as null when dns is omitted (e.g. admin-sourced actions)', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-admin', action: 'suspended', source: 'admin', username: 'someone', score: null, actorUsername: 'mod' })
      const { entries } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].dns_data).toBeNull()
    })

    it('persists actor_username for admin-sourced rows and leaves it null for scanner rows', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', source: 'admin', username: 'alice', score: null, actorUsername: 'mod_bob' })
      await db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'silenced', username: 'carol', score: 72 })
      const { entries } = await db.getScannerActionLog(instanceId, 10, 0)
      // newest first
      expect(entries[0].account_id).toBe('acct-2')
      expect(entries[0].actor_username).toBeNull()
      expect(entries[1].account_id).toBe('acct-1')
      expect(entries[1].actor_username).toBe('mod_bob')
    })

    it('exposes actor_username via getScannerActionsForAccount', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', source: 'admin', username: 'alice', score: null, actorUsername: 'mod_bob' })
      const rows = await db.getScannerActionsForAccount(instanceId, 'acct-1')
      expect(rows).toHaveLength(1)
      expect(rows[0].actor_username).toBe('mod_bob')
    })

    it('getScannerActionsForAccount respects sinceTimestamp without deleting older rows', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      db.default.prepare('UPDATE scanner_actions SET actioned_at = unixepoch() - ? WHERE instance_id = ? AND account_id = ?')
        .run(30 * 86400, instanceId, 'acct-1')
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })

      const cutoff = Math.floor(Date.now() / 1000) - 7 * 86400
      expect(await db.getScannerActionsForAccount(instanceId, 'acct-1', cutoff)).toHaveLength(1)
      expect(await db.getScannerActionsForAccount(instanceId, 'acct-1')).toHaveLength(2)
    })

    it('allows multiple actions for the same account', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      const { total } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(total).toBe(2)
    })

    it('does not mix actions across instances', async () => {
      const instanceId2 = makeInstance('https://other.social')
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      await db.recordScannerAction({ instanceId: instanceId2, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })

      const { entries: entries1 } = await db.getScannerActionLog(instanceId, 10, 0)
      const { entries: entries2 } = await db.getScannerActionLog(instanceId2, 10, 0)
      expect(entries1).toHaveLength(1)
      expect(entries1[0].action).toBe('suspended')
      expect(entries2).toHaveLength(1)
      expect(entries2[0].action).toBe('silenced')
    })
  })

  describe('hasScannerActionForAccount', () => {
    it('returns false when the account has no recorded action', async () => {
      expect(await db.hasScannerActionForAccount(instanceId, 'acct-1')).toBe(false)
    })

    it('returns true once an action is recorded', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      expect(await db.hasScannerActionForAccount(instanceId, 'acct-1')).toBe(true)
    })

    it('does not mix actions across instances', async () => {
      const instanceId2 = makeInstance('https://other.social')
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      expect(await db.hasScannerActionForAccount(instanceId2, 'acct-1')).toBe(false)
    })
  })

  describe('getLatestScannerActionsByAccount', () => {
    it('returns an empty map when accountIds is empty', async () => {
      const map = await db.getLatestScannerActionsByAccount(instanceId, [])
      expect(map.size).toBe(0)
    })

    it('returns the most recent action for each account', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'frozen', username: 'bob', score: 81 })

      const map = await db.getLatestScannerActionsByAccount(instanceId, ['acct-1', 'acct-2'])
      expect(map.get('acct-1')).toBe('suspended')
      expect(map.get('acct-2')).toBe('frozen')
    })

    it('only returns actions for the given instance', async () => {
      const instanceId2 = makeInstance('https://other.social')
      await db.recordScannerAction({ instanceId: instanceId2, accountId: 'acct-99', action: 'suspended', username: 'eve', score: 95 })

      const map = await db.getLatestScannerActionsByAccount(instanceId, ['acct-99'])
      expect(map.has('acct-99')).toBe(false)
    })

    it('only returns actions for the requested account IDs', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'frozen', username: 'bob', score: 81 })

      const map = await db.getLatestScannerActionsByAccount(instanceId, ['acct-1'])
      expect(map.has('acct-1')).toBe(true)
      expect(map.has('acct-2')).toBe(false)
    })
  })

  describe('getScannerActionLog', () => {
    it('returns empty results when no actions exist', async () => {
      const { entries, total } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(entries).toHaveLength(0)
      expect(total).toBe(0)
    })

    it('returns entries in descending order (newest first)', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'suspended', username: 'bob', score: 95 })

      const { entries } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].account_id).toBe('acct-2')
      expect(entries[1].account_id).toBe('acct-1')
    })

    it('respects limit and offset for pagination', async () => {
      for (let i = 1; i <= 5; i++) {
        await db.recordScannerAction({ instanceId, accountId: `acct-${i}`, action: 'silenced', username: `user${i}`, score: 70 + i })
      }
      const page1 = await db.getScannerActionLog(instanceId, 2, 0)
      const page2 = await db.getScannerActionLog(instanceId, 2, 2)
      expect(page1.entries).toHaveLength(2)
      expect(page2.entries).toHaveLength(2)
      expect(page1.total).toBe(5)
      expect(page1.entries[0].account_id).not.toBe(page2.entries[0].account_id)
    })

    it('includes the instance_url from the joined instances table', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      const { entries } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].instance_url).toBe('https://test.social')
    })

    describe('sinceTimestamp (plan-based retention window — display-only, nothing is deleted)', () => {
      const backdate = (accountId: string, secondsAgo: number) => {
        db.default.prepare('UPDATE scanner_actions SET actioned_at = unixepoch() - ? WHERE instance_id = ? AND account_id = ?')
          .run(secondsAgo, instanceId, accountId)
      }

      it('excludes entries older than the cutoff but keeps them in the database', async () => {
        await db.recordScannerAction({ instanceId, accountId: 'acct-old', action: 'silenced', username: 'old', score: 72 })
        backdate('acct-old', 30 * 86400) // 30 days ago
        await db.recordScannerAction({ instanceId, accountId: 'acct-new', action: 'suspended', username: 'new', score: 95 })

        const cutoff = Math.floor(Date.now() / 1000) - 7 * 86400
        const { entries, total } = await db.getScannerActionLog(instanceId, 10, 0, cutoff)
        expect(entries.map(e => e.account_id)).toEqual(['acct-new'])
        expect(total).toBe(1)

        // Still there when queried without a cutoff — nothing was deleted.
        expect((await db.getScannerActionLog(instanceId, 10, 0)).total).toBe(2)
      })

      it('with no sinceTimestamp, returns full history (self-hosted / unlimited retention)', async () => {
        await db.recordScannerAction({ instanceId, accountId: 'acct-old', action: 'silenced', username: 'old', score: 72 })
        backdate('acct-old', 365 * 86400)
        const { total } = await db.getScannerActionLog(instanceId, 10, 0)
        expect(total).toBe(1)
      })
    })
  })

  describe('getLatestActionsByAccount', () => {
    it('returns an empty map when accountIds is empty', async () => {
      const map = await db.getLatestActionsByAccount(instanceId, [])
      expect(map.size).toBe(0)
    })

    it('returns the latest scanner-sourced entry with its source', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      const map = await db.getLatestActionsByAccount(instanceId, ['acct-1'])
      expect(map.get('acct-1')).toEqual({ action: 'silenced', source: 'scanner' })
    })

    it('returns the latest admin-sourced entry with its source', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'frozen', source: 'admin', username: 'alice', score: null, notify: false })
      const map = await db.getLatestActionsByAccount(instanceId, ['acct-1'])
      expect(map.get('acct-1')).toEqual({ action: 'frozen', source: 'admin' })
    })

    it('returns the most recently inserted entry across sources', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'unsuspended', source: 'admin', username: 'alice', score: null, notify: false })
      const map = await db.getLatestActionsByAccount(instanceId, ['acct-1'])
      expect(map.get('acct-1')).toEqual({ action: 'unsuspended', source: 'admin' })
    })

    it('returns latest for each of multiple accounts independently', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'frozen', username: 'bob', score: 81 })
      const map = await db.getLatestActionsByAccount(instanceId, ['acct-1', 'acct-2'])
      expect(map.get('acct-1')).toEqual({ action: 'suspended', source: 'scanner' })
      expect(map.get('acct-2')).toEqual({ action: 'frozen', source: 'scanner' })
    })

    it('does not include accounts not in the requested list', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'frozen', username: 'bob', score: 81 })
      const map = await db.getLatestActionsByAccount(instanceId, ['acct-1'])
      expect(map.has('acct-1')).toBe(true)
      expect(map.has('acct-2')).toBe(false)
    })

    it('does not include actions from other instances', async () => {
      const instanceId2 = makeInstance('https://other.social')
      await db.recordScannerAction({ instanceId: instanceId2, accountId: 'acct-99', action: 'silenced', username: 'eve', score: 72 })
      const map = await db.getLatestActionsByAccount(instanceId, ['acct-99'])
      expect(map.has('acct-99')).toBe(false)
    })

    it('dedup: returns existing admin entry so re-recording is skipped', async () => {
      // After the scanner records an admin-silenced account, the next scan should
      // find this entry and skip re-recording (latestEntry.action === 'silenced').
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', source: 'admin', username: 'alice', score: null, notify: false })
      const map = await db.getLatestActionsByAccount(instanceId, ['acct-1'])
      const latestEntry = map.get('acct-1')
      expect(latestEntry?.action).toBe('silenced')
      expect(latestEntry?.action !== 'silenced').toBe(false) // dedup guard is false → skip
    })

    it('dedup: returns existing reversal so re-recording is skipped on subsequent scans', async () => {
      // First scan: scanner suspended account. Subsequent scan: admin unsuspended it,
      // reversal recorded. Third scan: dedup guard prevents duplicate unsuspended entry.
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'unsuspended', source: 'admin', username: 'alice', score: null, notify: false })
      const map = await db.getLatestActionsByAccount(instanceId, ['acct-1'])
      const latestEntry = map.get('acct-1')
      expect(latestEntry?.action).toBe('unsuspended')
      expect(latestEntry?.action !== 'unsuspended').toBe(false) // dedup guard is false → skip
    })
  })

  describe('recordScannerAction notify: false', () => {
    it('still writes the DB record when notify is false', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', source: 'admin', username: 'alice', score: null, notify: false })
      const { entries, total } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(total).toBe(1)
      expect(entries[0].source).toBe('admin')
      expect(entries[0].action).toBe('silenced')
    })

    it('records appear alongside scanner-sourced entries in the action log', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'frozen', username: 'alice', score: 80 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'silenced', source: 'admin', username: 'bob', score: null, notify: false })
      const { entries, total } = await db.getScannerActionLog(instanceId, 10, 0)
      expect(total).toBe(2)
      expect(entries[0].source).toBe('admin')
      expect(entries[1].source).toBe('scanner')
    })
  })

  describe('reversal detection via getLatestScannerActionsByAccount', () => {
    it('detects that a previously suspended account was unsuspended', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      const map = await db.getLatestScannerActionsByAccount(instanceId, ['acct-1'])
      const prevAction = map.get('acct-1')
      const accountSuspended = false // admin unsuspended it
      const wasReversed = prevAction === 'suspended' && !accountSuspended
      expect(wasReversed).toBe(true)
    })

    it('does not flag reversal when account is still in the actioned state', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      const map = await db.getLatestScannerActionsByAccount(instanceId, ['acct-1'])
      const prevAction = map.get('acct-1')
      const accountSilenced = true // still silenced
      const wasReversed = prevAction === 'silenced' && !accountSilenced
      expect(wasReversed).toBe(false)
    })

    it('does not flag reversal for unknown accounts', async () => {
      const map = await db.getLatestScannerActionsByAccount(instanceId, ['never-actioned'])
      expect(map.get('never-actioned')).toBeUndefined()
    })

    it('uses the most recent action when checking reversal', async () => {
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      await db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      const map = await db.getLatestScannerActionsByAccount(instanceId, ['acct-1'])
      // Most recent is suspended — reversal check should test suspended, not silenced
      expect(map.get('acct-1')).toBe('suspended')
    })
  })
})
