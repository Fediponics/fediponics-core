import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('scanner actions', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: number

  beforeEach(async () => {
    db = await getDb()
    const result = db.default.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run('https://test.social', 'cid', 'csecret')
    instanceId = result.lastInsertRowid as number
  })

  function makeInstance(url: string): number {
    const result = db.default.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run(url, 'cid', 'csecret')
    return result.lastInsertRowid as number
  }

  describe('recordScannerAction', () => {
    it('records a suspended action with score and username', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      const { entries } = db.getScannerActionLog(instanceId, 10, 0)
      expect(entries).toHaveLength(1)
      expect(entries[0].account_id).toBe('acct-1')
      expect(entries[0].action).toBe('suspended')
      expect(entries[0].username).toBe('alice')
      expect(entries[0].score).toBe(95)
    })

    it('records a silenced action with null score', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'silenced', username: 'bob', score: null })
      const { entries } = db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].score).toBeNull()
    })

    it('records a frozen action with null username', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-3', action: 'frozen', username: null, score: 82 })
      const { entries } = db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].username).toBeNull()
    })

    it('round-trips structured dns data through SQLite', () => {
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
      db.recordScannerAction({ instanceId, accountId: 'acct-dns', action: 'silenced', username: 'dnsuser', score: 71, dns })
      const { entries } = db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].dns_data).toEqual(dns)
    })

    it('stores dns_data as null when dns is omitted (e.g. admin-sourced actions)', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-admin', action: 'suspended', source: 'admin', username: 'someone', score: null, actorUsername: 'mod' })
      const { entries } = db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].dns_data).toBeNull()
    })

    it('persists actor_username for admin-sourced rows and leaves it null for scanner rows', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', source: 'admin', username: 'alice', score: null, actorUsername: 'mod_bob' })
      db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'silenced', username: 'carol', score: 72 })
      const { entries } = db.getScannerActionLog(instanceId, 10, 0)
      // newest first
      expect(entries[0].account_id).toBe('acct-2')
      expect(entries[0].actor_username).toBeNull()
      expect(entries[1].account_id).toBe('acct-1')
      expect(entries[1].actor_username).toBe('mod_bob')
    })

    it('exposes actor_username via getScannerActionsForAccount', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', source: 'admin', username: 'alice', score: null, actorUsername: 'mod_bob' })
      const rows = db.getScannerActionsForAccount(instanceId, 'acct-1')
      expect(rows).toHaveLength(1)
      expect(rows[0].actor_username).toBe('mod_bob')
    })

    it('allows multiple actions for the same account', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      const { total } = db.getScannerActionLog(instanceId, 10, 0)
      expect(total).toBe(2)
    })

    it('does not mix actions across instances', () => {
      const instanceId2 = makeInstance('https://other.social')
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      db.recordScannerAction({ instanceId: instanceId2, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })

      const { entries: entries1 } = db.getScannerActionLog(instanceId, 10, 0)
      const { entries: entries2 } = db.getScannerActionLog(instanceId2, 10, 0)
      expect(entries1).toHaveLength(1)
      expect(entries1[0].action).toBe('suspended')
      expect(entries2).toHaveLength(1)
      expect(entries2[0].action).toBe('silenced')
    })
  })

  describe('getLatestScannerActionsByAccount', () => {
    it('returns an empty map when accountIds is empty', () => {
      const map = db.getLatestScannerActionsByAccount(instanceId, [])
      expect(map.size).toBe(0)
    })

    it('returns the most recent action for each account', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'frozen', username: 'bob', score: 81 })

      const map = db.getLatestScannerActionsByAccount(instanceId, ['acct-1', 'acct-2'])
      expect(map.get('acct-1')).toBe('suspended')
      expect(map.get('acct-2')).toBe('frozen')
    })

    it('only returns actions for the given instance', () => {
      const instanceId2 = makeInstance('https://other.social')
      db.recordScannerAction({ instanceId: instanceId2, accountId: 'acct-99', action: 'suspended', username: 'eve', score: 95 })

      const map = db.getLatestScannerActionsByAccount(instanceId, ['acct-99'])
      expect(map.has('acct-99')).toBe(false)
    })

    it('only returns actions for the requested account IDs', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'frozen', username: 'bob', score: 81 })

      const map = db.getLatestScannerActionsByAccount(instanceId, ['acct-1'])
      expect(map.has('acct-1')).toBe(true)
      expect(map.has('acct-2')).toBe(false)
    })
  })

  describe('getScannerActionLog', () => {
    it('returns empty results when no actions exist', () => {
      const { entries, total } = db.getScannerActionLog(instanceId, 10, 0)
      expect(entries).toHaveLength(0)
      expect(total).toBe(0)
    })

    it('returns entries in descending order (newest first)', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      db.recordScannerAction({ instanceId, accountId: 'acct-2', action: 'suspended', username: 'bob', score: 95 })

      const { entries } = db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].account_id).toBe('acct-2')
      expect(entries[1].account_id).toBe('acct-1')
    })

    it('respects limit and offset for pagination', () => {
      for (let i = 1; i <= 5; i++) {
        db.recordScannerAction({ instanceId, accountId: `acct-${i}`, action: 'silenced', username: `user${i}`, score: 70 + i })
      }
      const page1 = db.getScannerActionLog(instanceId, 2, 0)
      const page2 = db.getScannerActionLog(instanceId, 2, 2)
      expect(page1.entries).toHaveLength(2)
      expect(page2.entries).toHaveLength(2)
      expect(page1.total).toBe(5)
      expect(page1.entries[0].account_id).not.toBe(page2.entries[0].account_id)
    })

    it('includes the instance_url from the joined instances table', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      const { entries } = db.getScannerActionLog(instanceId, 10, 0)
      expect(entries[0].instance_url).toBe('https://test.social')
    })
  })

  describe('reversal detection via getLatestScannerActionsByAccount', () => {
    it('detects that a previously suspended account was unsuspended', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      const map = db.getLatestScannerActionsByAccount(instanceId, ['acct-1'])
      const prevAction = map.get('acct-1')
      const accountSuspended = false // admin unsuspended it
      const wasReversed = prevAction === 'suspended' && !accountSuspended
      expect(wasReversed).toBe(true)
    })

    it('does not flag reversal when account is still in the actioned state', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      const map = db.getLatestScannerActionsByAccount(instanceId, ['acct-1'])
      const prevAction = map.get('acct-1')
      const accountSilenced = true // still silenced
      const wasReversed = prevAction === 'silenced' && !accountSilenced
      expect(wasReversed).toBe(false)
    })

    it('does not flag reversal for unknown accounts', () => {
      const map = db.getLatestScannerActionsByAccount(instanceId, ['never-actioned'])
      expect(map.get('never-actioned')).toBeUndefined()
    })

    it('uses the most recent action when checking reversal', () => {
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'silenced', username: 'alice', score: 72 })
      db.recordScannerAction({ instanceId, accountId: 'acct-1', action: 'suspended', username: 'alice', score: 95 })
      const map = db.getLatestScannerActionsByAccount(instanceId, ['acct-1'])
      // Most recent is suspended — reversal check should test suspended, not silenced
      expect(map.get('acct-1')).toBe('suspended')
    })
  })
})
