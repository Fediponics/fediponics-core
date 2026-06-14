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
    dns: null,
  }
}

describe('account_scan_results', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: number
  let otherInstanceId: number

  beforeEach(async () => {
    db = await getDb()
    const rawDb = (await import('./index.js')).default
    instanceId = rawDb.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run('https://test.social', 'cid', 'csecret').lastInsertRowid as number
    otherInstanceId = rawDb.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run('https://other.social', 'cid2', 'csecret2').lastInsertRowid as number
  })

  describe('upsertAccountScanResult', () => {
    it('inserts a new row', () => {
      db.upsertAccountScanResult({ instanceId, ...makeRow() })
      const row = db.getAccountScanResult(instanceId, '100')
      expect(row).not.toBeNull()
      expect(row?.username).toBe('alice')
      expect(row?.score).toBe(42)
      expect(row?.reasons).toEqual(['low_age'])
      expect(row?.predicted_action).toBe('none')
      expect(row?.did_action).toBe(false)
      expect(row?.account_status).toEqual(baseStatus)
      expect(row?.dns).toBeNull()
    })

    it('round-trips structured dns data through SQLite', () => {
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
      db.upsertAccountScanResult({ instanceId, ...makeRow(), dns })
      const row = db.getAccountScanResult(instanceId, '100')
      expect(row?.dns).toEqual(dns)
    })

    it('overwrites an existing row for the same (instance, account)', () => {
      db.upsertAccountScanResult({ instanceId, ...makeRow({ scanRunId: 1, score: 10 }) })
      db.upsertAccountScanResult({ instanceId, ...makeRow({ scanRunId: 2, score: 99, reasons: ['ipqs_bad'], predictedAction: 'suspended', didAction: true }) })
      const row = db.getAccountScanResult(instanceId, '100')
      expect(row?.scan_run_id).toBe(2)
      expect(row?.score).toBe(99)
      expect(row?.reasons).toEqual(['ipqs_bad'])
      expect(row?.predicted_action).toBe('suspended')
      expect(row?.did_action).toBe(true)
    })

    it('persists status flags faithfully', () => {
      const status = { suspended: true, silenced: false, disabled: true, approved: false, confirmed: false }
      db.upsertAccountScanResult({ instanceId, ...makeRow({ accountStatus: status }) })
      const row = db.getAccountScanResult(instanceId, '100')
      expect(row?.account_status).toEqual(status)
    })

    it('stores empty reasons as null but reads back as []', () => {
      db.upsertAccountScanResult({ instanceId, ...makeRow({ reasons: [] }) })
      const row = db.getAccountScanResult(instanceId, '100')
      expect(row?.reasons).toEqual([])
    })

    it('round-trips scan_ip_country through SQLite', () => {
      db.upsertAccountScanResult({ instanceId, ...makeRow(), ipCountryCode: 'DE' })
      const row = db.getAccountScanResult(instanceId, '100')
      expect(row?.scan_ip_country).toBe('DE')
    })

    it('stores null scan_ip_country when ipCountryCode is omitted', () => {
      db.upsertAccountScanResult({ instanceId, ...makeRow() })
      const row = db.getAccountScanResult(instanceId, '100')
      expect(row?.scan_ip_country).toBeNull()
    })
  })

  describe('pruneAccountScanResults', () => {
    it('deletes rows whose scan_run_id does not match', () => {
      db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '1', scanRunId: 1 }) })
      db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '2', scanRunId: 2 }) })
      db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '3', scanRunId: 2 }) })
      const deleted = db.pruneAccountScanResults(instanceId, 2)
      expect(deleted).toBe(1)
      expect(db.getAccountScanResult(instanceId, '1')).toBeNull()
      expect(db.getAccountScanResult(instanceId, '2')).not.toBeNull()
      expect(db.getAccountScanResult(instanceId, '3')).not.toBeNull()
    })

    it('leaves other instances untouched', () => {
      db.upsertAccountScanResult({ instanceId, ...makeRow({ accountId: '1', scanRunId: 1 }) })
      db.upsertAccountScanResult({ instanceId: otherInstanceId, ...makeRow({ accountId: '1', scanRunId: 1 }) })
      db.pruneAccountScanResults(instanceId, 99)
      expect(db.getAccountScanResult(instanceId, '1')).toBeNull()
      expect(db.getAccountScanResult(otherInstanceId, '1')).not.toBeNull()
    })
  })

  describe('getAccountScanResult', () => {
    it('returns null when no row exists', () => {
      expect(db.getAccountScanResult(instanceId, '999')).toBeNull()
    })

    it('does not leak rows across instances', () => {
      db.upsertAccountScanResult({ instanceId: otherInstanceId, ...makeRow({ accountId: '100' }) })
      expect(db.getAccountScanResult(instanceId, '100')).toBeNull()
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
      const rows = db.getAccountScanResults(instanceId)
      expect(rows.map((r) => r.account_id)).toEqual(['3', '2', '1'])
    })

    it('returns empty when the instance has no rows', () => {
      expect(db.getAccountScanResults(instanceId)).toEqual([])
    })

    it('does not leak rows across instances', () => {
      db.upsertAccountScanResult({ instanceId: otherInstanceId, ...makeRow({ accountId: '100' }) })
      expect(db.getAccountScanResults(instanceId)).toEqual([])
    })
  })
})
