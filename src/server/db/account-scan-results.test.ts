import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

const baseStatus = {
  suspended: false,
  silenced: false,
  disabled: false,
  approved: true,
  confirmed: true,
}

function makeRow(overrides: Partial<{
  accountId: string
  scanRunId: number
  username: string | null
  score: number
  rawScore: number
  reasons: string[]
  predictedAction: 'none' | 'silenced' | 'frozen' | 'suspended'
  didAction: boolean
  accountStatus: typeof baseStatus
}> = {}) {
  return {
    accountId: overrides.accountId ?? '100',
    scanRunId: overrides.scanRunId ?? 1,
    username: overrides.username ?? 'alice',
    score: overrides.score ?? 42,
    rawScore: overrides.rawScore ?? 42,
    reasons: overrides.reasons ?? ['low_age'],
    predictedAction: overrides.predictedAction ?? 'none' as const,
    didAction: overrides.didAction ?? false,
    accountStatus: overrides.accountStatus ?? baseStatus,
    inviteRequest: null,
    dns: null,
  }
}

describe('account_scan_results', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string
  let otherInstanceId: string

  beforeEach(async () => {
    db = await getDb()
    const rawDb = (await import('./index.js')).default
    instanceId = globalThis.crypto.randomUUID()
    rawDb.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://test.social', 'cid', 'csecret')
    otherInstanceId = globalThis.crypto.randomUUID()
    rawDb.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(otherInstanceId, 'https://other.social', 'cid2', 'csecret2')
  })

  describe('upsertAccountScanResult', () => {
    it('inserts a new row', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow() })
      const row = await db.getAccountScanResult(instanceId, '100')
      expect(row).not.toBeNull()
      expect(row?.username).toBe('alice')
      expect(row?.score).toBe(42)
      expect(row?.reasons).toEqual(['low_age'])
      expect(row?.predicted_action).toBe('none')
      expect(row?.did_action).toBe(false)
      expect(row?.account_status).toEqual(baseStatus)
      expect(row?.dns).toBeNull()
    })

    it('round-trips structured dns data through SQLite', async () => {
      const dns = {
        domain: 'example.com',
        hasMx: true, delegatesToDisposable: true,
        records: [{ exchange: 'mx.example.com', priority: 10, isDisposable: false }],
        spf: 'permissive' as const, dmarc: 'none' as const,
        rdap: {
          registration_date: '2024-01-01T00:00:00Z',
          expiration_date: '2025-01-01T00:00:00Z',
          last_changed_date: null,
          registrar: 'Test Registrar',
          status: ['ok'],
          dnssec: true,
        },
      }
      await db.upsertAccountScanResult({ instanceId, ...makeRow(), dns })
      const row = await db.getAccountScanResult(instanceId, '100')
      expect(row?.dns).toEqual(dns)
    })

    it('overwrites an existing row for the same (instance, account)', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ scanRunId: 1, score: 10 }) })
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ scanRunId: 2, score: 99, reasons: ['ipqs_bad'], predictedAction: 'suspended', didAction: true }) })
      const row = await db.getAccountScanResult(instanceId, '100')
      expect(row?.scan_run_id).toBe(2)
      expect(row?.score).toBe(99)
      expect(row?.reasons).toEqual(['ipqs_bad'])
      expect(row?.predicted_action).toBe('suspended')
      expect(row?.did_action).toBe(true)
    })

    it('persists status flags faithfully', async () => {
      const status = { suspended: true, silenced: false, disabled: true, approved: false, confirmed: false }
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountStatus: status }) })
      const row = await db.getAccountScanResult(instanceId, '100')
      expect(row?.account_status).toEqual(status)
    })

    it('stores empty reasons as null but reads back as []', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ reasons: [] }) })
      const row = await db.getAccountScanResult(instanceId, '100')
      expect(row?.reasons).toEqual([])
    })

    it('round-trips scan_ip_country through SQLite', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow(), ipCountryCode: 'DE' })
      const row = await db.getAccountScanResult(instanceId, '100')
      expect(row?.scan_ip_country).toBe('DE')
    })

    it('stores null scan_ip_country when ipCountryCode is omitted', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow() })
      const row = await db.getAccountScanResult(instanceId, '100')
      expect(row?.scan_ip_country).toBeNull()
    })
  })

  describe('commitScanSnapshot', () => {
    it('writes all results and prunes rows from prior runs atomically', async () => {
      // Seed a stale row from run 1
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: 'old', scanRunId: 1 }) })

      await db.commitScanSnapshot(
        [
          { instanceId, ...makeRow({ accountId: 'a', scanRunId: 2, score: 10 }) },
          { instanceId, ...makeRow({ accountId: 'b', scanRunId: 2, score: 20 }) },
        ],
        instanceId,
        2,
      )

      expect(await db.getAccountScanResult(instanceId, 'old')).toBeNull()
      expect((await db.getAccountScanResult(instanceId, 'a'))?.score).toBe(10)
      expect((await db.getAccountScanResult(instanceId, 'b'))?.score).toBe(20)
    })

    it('prunes stale rows even when results is empty', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '1', scanRunId: 1 }) })
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '2', scanRunId: 1 }) })

      await db.commitScanSnapshot([], instanceId, 99)

      expect(await db.getAccountScanResults(instanceId)).toHaveLength(0)
    })

    it('does not affect other instances', async () => {
      await db.upsertAccountScanResult({ instanceId: otherInstanceId, ...makeRow({ accountId: '1', scanRunId: 1 }) })

      await db.commitScanSnapshot([], instanceId, 99)

      expect(await db.getAccountScanResult(otherInstanceId, '1')).not.toBeNull()
    })

    // Regression test: the transaction callback must call the *Sync helpers
    // directly (not `void`-call the async-wrapped exported functions), or a
    // thrown error inside one upsert becomes a discarded promise rejection
    // instead of a real exception — the transaction would then commit
    // instead of roll back, silently dropping the failed account's prior row
    // when prune runs anyway.
    it('rolls back the whole snapshot, including the prune, if one row fails to write', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: 'ok', scanRunId: 1, score: 5 }) })
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: 'broken', scanRunId: 1, score: 5 }) })

      // better-sqlite3 refuses to bind `undefined` and throws synchronously —
      // a reliable way to force a genuine failure deep inside the transaction.
      const badRow = { instanceId, ...makeRow({ accountId: 'broken', scanRunId: 2, score: 99 }) }
      ;(badRow as unknown as { rawScore: unknown }).rawScore = undefined

      await expect(db.commitScanSnapshot(
        [
          { instanceId, ...makeRow({ accountId: 'ok', scanRunId: 2, score: 10 }) },
          badRow,
        ],
        instanceId,
        2,
      )).rejects.toThrow()

      // Whole transaction rolled back: neither the healthy account's new
      // score nor the prune of stale rows took effect.
      expect((await db.getAccountScanResult(instanceId, 'ok'))?.score).toBe(5)
      expect((await db.getAccountScanResult(instanceId, 'broken'))?.score).toBe(5)
    })
  })

  describe('pruneAccountScanResults', () => {
    it('deletes rows whose scan_run_id does not match', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '1', scanRunId: 1 }) })
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '2', scanRunId: 2 }) })
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '3', scanRunId: 2 }) })
      const deleted = await db.pruneAccountScanResults(instanceId, 2)
      expect(deleted).toBe(1)
      expect(await db.getAccountScanResult(instanceId, '1')).toBeNull()
      expect(await db.getAccountScanResult(instanceId, '2')).not.toBeNull()
      expect(await db.getAccountScanResult(instanceId, '3')).not.toBeNull()
    })

    it('leaves other instances untouched', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '1', scanRunId: 1 }) })
      await db.upsertAccountScanResult({ instanceId: otherInstanceId, ...makeRow({ accountId: '1', scanRunId: 1 }) })
      await db.pruneAccountScanResults(instanceId, 99)
      expect(await db.getAccountScanResult(instanceId, '1')).toBeNull()
      expect(await db.getAccountScanResult(otherInstanceId, '1')).not.toBeNull()
    })
  })

  describe('getAccountScanResult', () => {
    it('returns null when no row exists', async () => {
      expect(await db.getAccountScanResult(instanceId, '999')).toBeNull()
    })

    it('does not leak rows across instances', async () => {
      await db.upsertAccountScanResult({ instanceId: otherInstanceId, ...makeRow({ accountId: '100' }) })
      expect(await db.getAccountScanResult(instanceId, '100')).toBeNull()
    })
  })

  describe('getAccountScanResults', () => {
    it('returns rows sorted by scanned_at descending', async () => {
      // upsertAccountScanResult uses unixepoch() so all rows land in the same
      // second — insert via raw SQL with explicit timestamps to get a meaningful order.
      const rawDb = (await import('./index.js')).default
      const now = Math.floor(Date.now() / 1000)
      rawDb.prepare(`
        INSERT INTO account_scan_results
          (instance_id, account_id, scan_run_id, score, raw_score, predicted_action, scanned_at)
        VALUES (?, ?, 1, 10, 10, 'none', ?), (?, ?, 1, 90, 90, 'none', ?), (?, ?, 1, 50, 50, 'none', ?)
      `).run(instanceId, '1', now - 2, instanceId, '2', now - 1, instanceId, '3', now)
      const rows = await db.getAccountScanResults(instanceId)
      expect(rows.map((r) => r.account_id)).toEqual(['3', '2', '1'])
    })

    it('returns empty when the instance has no rows', async () => {
      expect(await db.getAccountScanResults(instanceId)).toEqual([])
    })

    it('does not leak rows across instances', async () => {
      await db.upsertAccountScanResult({ instanceId: otherInstanceId, ...makeRow({ accountId: '100' }) })
      expect(await db.getAccountScanResults(instanceId)).toEqual([])
    })
  })

  describe('countPendingReviewLogResults', () => {
    const pending = { ...baseStatus, approved: false }

    it('counts only un-actioned, unapproved rows for the instance', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '1', accountStatus: pending }) })
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '2', accountStatus: pending }) })
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '3' }) })
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '4', accountStatus: pending, predictedAction: 'suspended' }) })
      await db.upsertAccountScanResult({ instanceId: otherInstanceId, ...makeRow({ accountId: '5', accountStatus: pending }) })
      expect(await db.countPendingReviewLogResults(instanceId)).toBe(2)
    })

    it('returns 0 when every row is already approved (open registration)', async () => {
      await db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '1' }) })
      expect(await db.countPendingReviewLogResults(instanceId)).toBe(0)
    })
  })
})
