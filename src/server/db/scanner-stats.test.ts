import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

type RawDb = { prepare(sql: string): { run(...args: unknown[]): void } }

// Insert a scanner_actions row. `actionedAt` is a unix-seconds timestamp;
// `signals` becomes the JSON scan_signals column read by getAppScannerReasonCounts.
function insertAction(
  rawDb: RawDb,
  instanceId: string,
  opts: { action?: string; actionedAt?: number; signals?: { key: string; score?: number }[] } = {},
) {
  rawDb.prepare(`
    INSERT INTO scanner_actions (instance_id, account_id, action, actioned_at, scan_signals)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    instanceId,
    'acct1',
    opts.action ?? 'silenced',
    opts.actionedAt ?? Math.floor(Date.now() / 1000),
    opts.signals ? JSON.stringify(opts.signals) : null,
  )
}

// Insert a scanner_daily_stats row for a given date string ('YYYY-MM-DD').
function insertDay(rawDb: RawDb, instanceId: string, date: string, overrides: Record<string, number> = {}) {
  rawDb.prepare(`
    INSERT INTO scanner_daily_stats (instance_id, date, runs, accounts_checked, accounts_actioned, accounts_silenced, accounts_frozen, accounts_suspended, ipqs_api_calls, ipqs_cache_hits)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    instanceId, date,
    overrides.runs ?? 1,
    overrides.accounts_checked ?? 10,
    overrides.accounts_actioned ?? 2,
    overrides.accounts_silenced ?? 1,
    overrides.accounts_frozen ?? 0,
    overrides.accounts_suspended ?? 1,
    overrides.ipqs_api_calls ?? 5,
    overrides.ipqs_cache_hits ?? 3,
  )
}

describe('scanner-stats', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let rawDb: Awaited<ReturnType<typeof getDb>>['default']
  let instanceId: string

  beforeEach(async () => {
    db = await getDb()
    rawDb = db.default
    const r = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://stats.test', 'cid', 'csec')
    instanceId = r
  })

  describe('getScannerStats', () => {
    it('returns all-zero totals when no data', () => {
      const stats = db.getScannerStats(instanceId)
      expect(stats.total.runs).toBe(0)
      expect(stats.total.checked).toBe(0)
    })

    it('sums all rows into total', () => {
      insertDay(rawDb as RawDb, instanceId, '2025-01-01', { runs: 2, accounts_checked: 20 })
      insertDay(rawDb as RawDb, instanceId, '2025-02-01', { runs: 3, accounts_checked: 30 })
      const stats = db.getScannerStats(instanceId)
      expect(stats.total.runs).toBe(5)
      expect(stats.total.checked).toBe(50)
    })

    it('does not include data from other instances', () => {
      const r2 = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r2, 'https://other.test', 'cid2', 'csec2')
      insertDay(rawDb as RawDb, r2, '2025-01-01', { runs: 99 })
      const stats = db.getScannerStats(instanceId)
      expect(stats.total.runs).toBe(0)
    })
  })

  describe('getScannerStatsByDay', () => {
    it('returns rows for the given year/month', () => {
      insertDay(rawDb as RawDb, instanceId, '2025-03-01')
      insertDay(rawDb as RawDb, instanceId, '2025-03-15')
      insertDay(rawDb as RawDb, instanceId, '2025-04-01')
      const rows = db.getScannerStatsByDay(instanceId, 2025, 3)
      expect(rows).toHaveLength(2)
      expect(rows[0].period).toBe('2025-03-01')
      expect(rows[1].period).toBe('2025-03-15')
    })

    it('returns empty array when no data for that month', () => {
      expect(db.getScannerStatsByDay(instanceId, 2025, 6)).toHaveLength(0)
    })
  })

  describe('getScannerStatsByMonth', () => {
    it('groups daily rows into months', () => {
      insertDay(rawDb as RawDb, instanceId, '2025-01-01', { runs: 1 })
      insertDay(rawDb as RawDb, instanceId, '2025-01-15', { runs: 2 })
      insertDay(rawDb as RawDb, instanceId, '2025-02-01', { runs: 4 })
      const rows = db.getScannerStatsByMonth(instanceId, 2025)
      const jan = rows.find(r => r.period === '2025-01')
      const feb = rows.find(r => r.period === '2025-02')
      expect(jan?.runs).toBe(3)
      expect(feb?.runs).toBe(4)
    })
  })

  describe('getScannerStatsHistory', () => {
    it('groups by month when groupBy="month"', () => {
      insertDay(rawDb as RawDb, instanceId, '2025-01-01')
      insertDay(rawDb as RawDb, instanceId, '2025-02-01')
      const rows = db.getScannerStatsHistory(instanceId, 'month')
      const periods = rows.map(r => r.period)
      expect(periods).toContain('2025-01')
      expect(periods).toContain('2025-02')
    })

    it('groups by year when groupBy="year"', () => {
      insertDay(rawDb as RawDb, instanceId, '2024-06-01')
      insertDay(rawDb as RawDb, instanceId, '2025-06-01')
      const rows = db.getScannerStatsHistory(instanceId, 'year')
      const periods = rows.map(r => r.period)
      expect(periods).toContain('2024')
      expect(periods).toContain('2025')
    })
  })

  describe('getAppScannerStats (cross-instance)', () => {
    it('returns zero totals with no data', () => {
      const stats = db.getAppScannerStats()
      expect(stats.total.runs).toBe(0)
    })

    it('aggregates across all instances when no instanceId given', () => {
      const r2 = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r2, 'https://inst2.test', 'cid2', 'csec2')
      insertDay(rawDb as RawDb, instanceId, '2025-01-01', { runs: 5 })
      insertDay(rawDb as RawDb, r2, '2025-01-01', { runs: 3 })
      const stats = db.getAppScannerStats()
      expect(stats.total.runs).toBe(8)
    })

    it('scopes to a single instance when instanceId is given', () => {
      const r2 = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r2, 'https://inst2.test', 'cid2', 'csec2')
      insertDay(rawDb as RawDb, instanceId, '2025-01-01', { runs: 5 })
      insertDay(rawDb as RawDb, r2, '2025-01-01', { runs: 3 })
      const stats = db.getAppScannerStats(instanceId)
      expect(stats.total.runs).toBe(5)
    })
  })

  describe('getAppScannerStatsByDay', () => {
    it('returns daily rows across all instances', () => {
      const r2 = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r2, 'https://d2.test', 'cid2', 'csec2')
      insertDay(rawDb as RawDb, instanceId, '2025-05-10', { runs: 2 })
      insertDay(rawDb as RawDb, r2, '2025-05-10', { runs: 3 })
      insertDay(rawDb as RawDb, instanceId, '2025-06-01', { runs: 1 })
      const rows = db.getAppScannerStatsByDay(undefined, 2025, 5)
      expect(rows).toHaveLength(1)
      expect(rows[0].period).toBe('2025-05-10')
      expect(rows[0].runs).toBe(5)
    })

    it('scopes to a single instance when instanceId given', () => {
      insertDay(rawDb as RawDb, instanceId, '2025-05-01', { runs: 7 })
      const rows = db.getAppScannerStatsByDay(instanceId, 2025, 5)
      expect(rows[0].runs).toBe(7)
    })
  })

  describe('getAppScannerStatsByMonth', () => {
    it('groups days into months across all instances', () => {
      const r2 = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r2, 'https://m2.test', 'cid2', 'csec2')
      insertDay(rawDb as RawDb, instanceId, '2025-03-01', { runs: 1 })
      insertDay(rawDb as RawDb, r2, '2025-03-15', { runs: 2 })
      const rows = db.getAppScannerStatsByMonth(undefined, 2025)
      const mar = rows.find(r => r.period === '2025-03')
      expect(mar?.runs).toBe(3)
    })
  })

  describe('getAppScannerStatsHistory', () => {
    it('groups by month across all instances', () => {
      insertDay(rawDb as RawDb, instanceId, '2025-01-01', { runs: 1 })
      insertDay(rawDb as RawDb, instanceId, '2025-02-01', { runs: 2 })
      const rows = db.getAppScannerStatsHistory(undefined, 'month')
      expect(rows.map(r => r.period)).toContain('2025-01')
    })

    it('groups by year across all instances', () => {
      insertDay(rawDb as RawDb, instanceId, '2024-01-01', { runs: 1 })
      insertDay(rawDb as RawDb, instanceId, '2025-01-01', { runs: 2 })
      const rows = db.getAppScannerStatsHistory(undefined, 'year')
      expect(rows.map(r => r.period)).toContain('2024')
      expect(rows.map(r => r.period)).toContain('2025')
    })

    it('scopes to a single instance when instanceId given', () => {
      const r2 = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r2, 'https://h2.test', 'cid2', 'csec2')
      insertDay(rawDb as RawDb, instanceId, '2025-06-01', { runs: 10 })
      insertDay(rawDb as RawDb, r2, '2025-06-01', { runs: 99 })
      const rows = db.getAppScannerStatsHistory(instanceId, 'month')
      const jun = rows.find(r => r.period === '2025-06')
      expect(jun?.runs).toBe(10)
    })
  })

  describe('getAppScannerReasonCounts', () => {
    it('is not stopped by a record whose signals are corrupt or the wrong shape', () => {
      const at = (iso: string) => Math.floor(Date.parse(iso) / 1000)
      const raw = rawDb as RawDb
      insertAction(raw, instanceId, { actionedAt: at('2025-03-10T00:00:00Z'), signals: [{ key: 'trailingDigits' }] })
      const bad = raw.prepare("INSERT INTO scanner_actions (instance_id, account_id, action, actioned_at, scan_signals) VALUES (?, 'acct1', 'suspended', ?, ?)")
      for (const signals of ['{not json', '{"key":"digitRatio"}', '["digitRatio", 7, null]', '"text"']) {
        bad.run(instanceId, at('2025-03-11T00:00:00Z'), signals)
      }

      const before = db.getAppScannerReasonCounts(instanceId, { year: 2025, month: 3 })
      expect(before.counts).toEqual([{ reason: 'Username ends with digits', count: 1, points: 0 }])
      expect(before.debug).toEqual({ total_actioned: 5, has_signals: 5 })

      db.rollUpAndDeleteScannerActions(at('2025-06-01T00:00:00Z'))
      const left = (rawDb as unknown as { prepare(sql: string): { get(): { n: number } } })
        .prepare('SELECT COUNT(*) AS n FROM scanner_actions').get().n
      expect(left).toBe(0)
      expect(db.getAppScannerReasonCounts(instanceId, { year: 2025, month: 3 })).toEqual(before)
    })

    it('keeps the same counts after old action records are rolled up and deleted', () => {
      const at = (iso: string) => Math.floor(Date.parse(iso) / 1000)
      insertAction(rawDb as RawDb, instanceId, { actionedAt: at('2025-03-10T00:00:00Z'), signals: [{ key: 'trailingDigits' }, { key: 'digitRatio' }] })
      insertAction(rawDb as RawDb, instanceId, { actionedAt: at('2025-03-20T00:00:00Z'), signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, instanceId, { actionedAt: at('2025-03-25T00:00:00Z') })
      insertAction(rawDb as RawDb, instanceId, { actionedAt: at('2025-04-02T00:00:00Z'), signals: [{ key: 'digitRatio' }] })
      insertAction(rawDb as RawDb, instanceId, { action: 'unsilenced', actionedAt: at('2025-03-11T00:00:00Z'), signals: [{ key: 'digitRatio' }] })
      const before = {
        march: db.getAppScannerReasonCounts(instanceId, { year: 2025, month: 3 }),
        year: db.getAppScannerReasonCounts(instanceId, { year: 2025 }),
        all: db.getAppScannerReasonCounts(),
      }
      expect(before.march.debug).toEqual({ total_actioned: 3, has_signals: 2 })

      // Cuts through March: two of its records go, one stays live.
      db.rollUpAndDeleteScannerActions(at('2025-03-22T00:00:00Z'))
      db.rollUpAndDeleteScannerActions(at('2025-03-22T00:00:00Z'))
      const left = (rawDb as unknown as { prepare(sql: string): { get(): { n: number } } })
        .prepare('SELECT COUNT(*) AS n FROM scanner_actions').get().n
      expect(left).toBe(2)

      expect(db.getAppScannerReasonCounts(instanceId, { year: 2025, month: 3 })).toEqual(before.march)
      expect(db.getAppScannerReasonCounts(instanceId, { year: 2025 })).toEqual(before.year)
      expect(db.getAppScannerReasonCounts()).toEqual(before.all)
      expect(db.getAppScannerReasonCounts(instanceId, { year: 2024 }).counts).toEqual([])
    })

    it('counts signals grouped by their resolved label', () => {
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'digitRatio' }] })
      const { counts } = db.getAppScannerReasonCounts()
      expect(counts).toContainEqual({ reason: 'Username ends with digits', count: 2, points: 0 })
      expect(counts).toContainEqual({ reason: 'Username is mostly digits', count: 1, points: 0 })
    })

    it('falls back to the raw key when no label is registered for it', () => {
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'totallyUnknownKey' }] })
      const { counts } = db.getAppScannerReasonCounts()
      expect(counts).toContainEqual({ reason: 'totallyUnknownKey', count: 1, points: 0 })
    })

    it('only counts silenced/frozen/suspended/sensitized actions, not "none"', () => {
      insertAction(rawDb as RawDb, instanceId, { action: 'none', signals: [{ key: 'trailingDigits' }] })
      const { counts } = db.getAppScannerReasonCounts()
      expect(counts).toHaveLength(0)
    })

    it('ignores rows with no scan_signals', () => {
      insertAction(rawDb as RawDb, instanceId, { signals: undefined })
      const { counts, debug } = db.getAppScannerReasonCounts()
      expect(counts).toHaveLength(0)
      expect(debug.total_actioned).toBe(1)
      expect(debug.has_signals).toBe(0)
    })

    it('reports debug totals separately from the signal counts', () => {
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, instanceId, { signals: undefined })
      const { debug } = db.getAppScannerReasonCounts()
      expect(debug.total_actioned).toBe(2)
      expect(debug.has_signals).toBe(1)
    })

    it('scopes to a single instance when instanceId is given', () => {
      const r2 = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r2, 'https://reasons2.test', 'cid2', 'csec2')
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, r2, { signals: [{ key: 'trailingDigits' }] })
      const { counts } = db.getAppScannerReasonCounts(instanceId)
      expect(counts).toEqual([{ reason: 'Username ends with digits', count: 1, points: 0 }])
    })

    it('filters to a specific year+month window', () => {
      const inWindow = Math.floor(new Date('2025-03-15T00:00:00Z').getTime() / 1000)
      const outOfWindow = Math.floor(new Date('2025-04-01T00:00:00Z').getTime() / 1000)
      insertAction(rawDb as RawDb, instanceId, { actionedAt: inWindow, signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, instanceId, { actionedAt: outOfWindow, signals: [{ key: 'digitRatio' }] })
      const { counts } = db.getAppScannerReasonCounts(undefined, { year: 2025, month: 3 })
      expect(counts).toEqual([{ reason: 'Username ends with digits', count: 1, points: 0 }])
    })

    it('filters to a whole year when only year is given', () => {
      const inYear = Math.floor(new Date('2025-06-01T00:00:00Z').getTime() / 1000)
      const outOfYear = Math.floor(new Date('2024-12-31T00:00:00Z').getTime() / 1000)
      insertAction(rawDb as RawDb, instanceId, { actionedAt: inYear, signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, instanceId, { actionedAt: outOfYear, signals: [{ key: 'digitRatio' }] })
      const { counts } = db.getAppScannerReasonCounts(undefined, { year: 2025 })
      expect(counts).toEqual([{ reason: 'Username ends with digits', count: 1, points: 0 }])
    })

    it('falls back to a whole-year window when month is out of range (defensive against an invalid date string)', () => {
      const inYear = Math.floor(new Date('2025-06-01T00:00:00Z').getTime() / 1000)
      const outOfYear = Math.floor(new Date('2024-06-01T00:00:00Z').getTime() / 1000)
      insertAction(rawDb as RawDb, instanceId, { actionedAt: inYear, signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, instanceId, { actionedAt: outOfYear, signals: [{ key: 'digitRatio' }] })
      // month:13 is invalid, so this degrades to the validYear-only branch (whole 2025).
      const { counts } = db.getAppScannerReasonCounts(undefined, { year: 2025, month: 13 })
      expect(counts).toEqual([{ reason: 'Username ends with digits', count: 1, points: 0 }])
    })

    it('sorts counts descending and truncates to the limit', () => {
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits' }] })
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'digitRatio' }] })
      const { counts } = db.getAppScannerReasonCounts(undefined, {}, 1)
      expect(counts).toEqual([{ reason: 'Username ends with digits', count: 3, points: 0 }])
    })

    it('sums multiple signals from the same action row', () => {
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits' }, { key: 'digitRatio' }] })
      const { counts } = db.getAppScannerReasonCounts()
      expect(counts).toContainEqual({ reason: 'Username ends with digits', count: 1, points: 0 })
      expect(counts).toContainEqual({ reason: 'Username is mostly digits', count: 1, points: 0 })
    })

    it('sums each signal\'s scores into points, including variable scores', () => {
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits', score: 1 }, { key: 'digitRatio', score: 4 }] })
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits', score: 1 }, { key: 'digitRatio', score: 2.5 }] })
      const { counts } = db.getAppScannerReasonCounts()
      expect(counts).toContainEqual({ reason: 'Username ends with digits', count: 2, points: 2 })
      expect(counts).toContainEqual({ reason: 'Username is mostly digits', count: 2, points: 6.5 })
    })

    it('ranks by points and cuts the top-N by points when sort is points', () => {
      for (let i = 0; i < 3; i++) insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits', score: 1 }] })
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'digitRatio', score: 10 }] })
      expect(db.getAppScannerReasonCounts(undefined, {}, 1).counts).toEqual([{ reason: 'Username ends with digits', count: 3, points: 3 }])
      expect(db.getAppScannerReasonCounts(undefined, { sort: 'points' }, 1).counts).toEqual([{ reason: 'Username is mostly digits', count: 1, points: 10 }])
    })

    it('breaks a frequency tie on points', () => {
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits', score: 1 }] })
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'digitRatio', score: 10 }] })
      expect(db.getAppScannerReasonCounts(undefined, {}, 1).counts).toEqual([{ reason: 'Username is mostly digits', count: 1, points: 10 }])
    })

    it('breaks a points tie on frequency', () => {
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'digitRatio', score: 6 }] })
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits', score: 3 }] })
      insertAction(rawDb as RawDb, instanceId, { signals: [{ key: 'trailingDigits', score: 3 }] })
      expect(db.getAppScannerReasonCounts(undefined, { sort: 'points' }, 1).counts).toEqual([{ reason: 'Username ends with digits', count: 2, points: 6 }])
    })

    it('keeps points after old action records are rolled up and deleted', () => {
      const at = (iso: string) => Math.floor(Date.parse(iso) / 1000)
      insertAction(rawDb as RawDb, instanceId, { actionedAt: at('2025-03-10T00:00:00Z'), signals: [{ key: 'digitRatio', score: 3 }] })
      insertAction(rawDb as RawDb, instanceId, { actionedAt: at('2025-03-20T00:00:00Z'), signals: [{ key: 'digitRatio', score: 5 }] })
      const before = db.getAppScannerReasonCounts(instanceId, { year: 2025, month: 3, sort: 'points' })
      expect(before.counts).toEqual([{ reason: 'Username is mostly digits', count: 2, points: 8 }])
      db.rollUpAndDeleteScannerActions(at('2025-03-15T00:00:00Z'))
      db.rollUpAndDeleteScannerActions(at('2025-06-01T00:00:00Z'))
      expect(db.getAppScannerReasonCounts(instanceId, { year: 2025, month: 3, sort: 'points' })).toEqual(before)
    })
  })
})
