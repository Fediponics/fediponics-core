import db from './client.js'

export interface ScannerStatsPeriod {
  runs: number
  checked: number
  actioned: number
  silenced: number
  frozen: number
  suspended: number
  ipqs_api_calls: number
  ipqs_cache_hits: number
}

export interface ScannerStats {
  today: ScannerStatsPeriod
  week: ScannerStatsPeriod
  month: ScannerStatsPeriod
  year: ScannerStatsPeriod
  total: ScannerStatsPeriod
}

export interface ScannerStatsHistoryRow extends ScannerStatsPeriod {
  period: string
}

const DAILY_SELECT = `
  SELECT
    COALESCE(SUM(runs),               0) as runs,
    COALESCE(SUM(accounts_checked),   0) as checked,
    COALESCE(SUM(accounts_actioned),  0) as actioned,
    COALESCE(SUM(accounts_silenced),  0) as silenced,
    COALESCE(SUM(accounts_frozen),    0) as frozen,
    COALESCE(SUM(accounts_suspended), 0) as suspended,
    COALESCE(SUM(ipqs_api_calls),     0) as ipqs_api_calls,
    COALESCE(SUM(ipqs_cache_hits),    0) as ipqs_cache_hits
  FROM scanner_daily_stats
  WHERE instance_id = ?`

export function getScannerStats(instanceId: number): ScannerStats {
  const since = (dateExpr: string) =>
    db.prepare(`${DAILY_SELECT} AND date >= ${dateExpr}`)
      .get(instanceId) as ScannerStatsPeriod
  return {
    today: db.prepare(`${DAILY_SELECT} AND date = strftime('%Y-%m-%d', 'now')`).get(instanceId) as ScannerStatsPeriod,
    week:  since(`strftime('%Y-%m-%d', 'now', '-6 days')`),
    month: since(`strftime('%Y-%m-%d', 'now', 'start of month')`),
    year:  since(`strftime('%Y-%m-%d', 'now', 'start of year')`),
    total: db.prepare(`${DAILY_SELECT}`).get(instanceId) as ScannerStatsPeriod,
  }
}

export function getScannerStatsByDay(instanceId: number, year: number, month: number): ScannerStatsHistoryRow[] {
  const prefix = `${year}-${String(month).padStart(2, '0')}-`
  return db.prepare(`
    SELECT
      date                              AS period,
      runs,
      accounts_checked                  AS checked,
      accounts_actioned                 AS actioned,
      accounts_silenced                 AS silenced,
      accounts_frozen                   AS frozen,
      accounts_suspended                AS suspended,
      ipqs_api_calls,
      ipqs_cache_hits
    FROM scanner_daily_stats
    WHERE instance_id = ? AND date LIKE ?
    ORDER BY date ASC
  `).all(instanceId, prefix + '%') as ScannerStatsHistoryRow[]
}

export function getScannerStatsByMonth(instanceId: number, year: number): ScannerStatsHistoryRow[] {
  return db.prepare(`
    SELECT
      strftime('%Y-%m', date)           AS period,
      COALESCE(SUM(runs),               0) AS runs,
      COALESCE(SUM(accounts_checked),   0) AS checked,
      COALESCE(SUM(accounts_actioned),  0) AS actioned,
      COALESCE(SUM(accounts_silenced),  0) AS silenced,
      COALESCE(SUM(accounts_frozen),    0) AS frozen,
      COALESCE(SUM(accounts_suspended), 0) AS suspended,
      COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
      COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
    FROM scanner_daily_stats
    WHERE instance_id = ? AND date LIKE ?
    GROUP BY period
    ORDER BY period ASC
  `).all(instanceId, `${year}-%`) as ScannerStatsHistoryRow[]
}

export function getScannerStatsHistory(instanceId: number, groupBy: 'month' | 'year'): ScannerStatsHistoryRow[] {
  const fmt = groupBy === 'year' ? '%Y' : '%Y-%m'
  return db.prepare(`
    SELECT
      strftime('${fmt}', date)          AS period,
      COALESCE(SUM(runs),               0) AS runs,
      COALESCE(SUM(accounts_checked),   0) AS checked,
      COALESCE(SUM(accounts_actioned),  0) AS actioned,
      COALESCE(SUM(accounts_silenced),  0) AS silenced,
      COALESCE(SUM(accounts_frozen),    0) AS frozen,
      COALESCE(SUM(accounts_suspended), 0) AS suspended,
      COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
      COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
    FROM scanner_daily_stats
    WHERE instance_id = ?
    GROUP BY period
    ORDER BY period DESC
  `).all(instanceId) as ScannerStatsHistoryRow[]
}

// ── Cross-instance (app-admin) stats ──────────────────────────────────────────

const APP_AGG_SELECT = `
  SELECT
    COALESCE(SUM(runs),               0) AS runs,
    COALESCE(SUM(accounts_checked),   0) AS checked,
    COALESCE(SUM(accounts_actioned),  0) AS actioned,
    COALESCE(SUM(accounts_silenced),  0) AS silenced,
    COALESCE(SUM(accounts_frozen),    0) AS frozen,
    COALESCE(SUM(accounts_suspended), 0) AS suspended,
    COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
    COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
  FROM scanner_daily_stats
  WHERE 1=1`

export function getAppScannerStats(instanceId?: number): ScannerStats {
  const idf = instanceId != null ? ' AND instance_id = ?' : ''
  const p: unknown[] = instanceId != null ? [instanceId] : []
  return {
    today: db.prepare(`${APP_AGG_SELECT} AND date = strftime('%Y-%m-%d','now')${idf}`).get(...p) as ScannerStatsPeriod,
    week:  db.prepare(`${APP_AGG_SELECT} AND date >= strftime('%Y-%m-%d','now','-6 days')${idf}`).get(...p) as ScannerStatsPeriod,
    month: db.prepare(`${APP_AGG_SELECT} AND date >= strftime('%Y-%m-%d','now','start of month')${idf}`).get(...p) as ScannerStatsPeriod,
    year:  db.prepare(`${APP_AGG_SELECT} AND date >= strftime('%Y-%m-%d','now','start of year')${idf}`).get(...p) as ScannerStatsPeriod,
    total: db.prepare(`${APP_AGG_SELECT}${idf}`).get(...p) as ScannerStatsPeriod,
  }
}

export function getAppScannerStatsByDay(instanceId: number | undefined, year: number, month: number): ScannerStatsHistoryRow[] {
  const prefix = `${year}-${String(month).padStart(2, '0')}-`
  const idf = instanceId != null ? ' AND instance_id = ?' : ''
  const p: unknown[] = instanceId != null ? [prefix + '%', instanceId] : [prefix + '%']
  return db.prepare(`
    SELECT
      date                              AS period,
      COALESCE(SUM(runs),               0) AS runs,
      COALESCE(SUM(accounts_checked),   0) AS checked,
      COALESCE(SUM(accounts_actioned),  0) AS actioned,
      COALESCE(SUM(accounts_silenced),  0) AS silenced,
      COALESCE(SUM(accounts_frozen),    0) AS frozen,
      COALESCE(SUM(accounts_suspended), 0) AS suspended,
      COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
      COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
    FROM scanner_daily_stats
    WHERE date LIKE ?${idf}
    GROUP BY date
    ORDER BY date ASC
  `).all(...p) as ScannerStatsHistoryRow[]
}

export function getAppScannerStatsByMonth(instanceId: number | undefined, year: number): ScannerStatsHistoryRow[] {
  const idf = instanceId != null ? ' AND instance_id = ?' : ''
  const p: unknown[] = instanceId != null ? [`${year}-%`, instanceId] : [`${year}-%`]
  return db.prepare(`
    SELECT
      strftime('%Y-%m', date)           AS period,
      COALESCE(SUM(runs),               0) AS runs,
      COALESCE(SUM(accounts_checked),   0) AS checked,
      COALESCE(SUM(accounts_actioned),  0) AS actioned,
      COALESCE(SUM(accounts_silenced),  0) AS silenced,
      COALESCE(SUM(accounts_frozen),    0) AS frozen,
      COALESCE(SUM(accounts_suspended), 0) AS suspended,
      COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
      COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
    FROM scanner_daily_stats
    WHERE date LIKE ?${idf}
    GROUP BY period
    ORDER BY period ASC
  `).all(...p) as ScannerStatsHistoryRow[]
}

export function getAppScannerStatsHistory(instanceId: number | undefined, groupBy: 'month' | 'year'): ScannerStatsHistoryRow[] {
  const fmt = groupBy === 'year' ? '%Y' : '%Y-%m'
  const whereClause = instanceId != null ? ' WHERE instance_id = ?' : ''
  const p: unknown[] = instanceId != null ? [instanceId] : []
  return db.prepare(`
    SELECT
      strftime('${fmt}', date)          AS period,
      COALESCE(SUM(runs),               0) AS runs,
      COALESCE(SUM(accounts_checked),   0) AS checked,
      COALESCE(SUM(accounts_actioned),  0) AS actioned,
      COALESCE(SUM(accounts_silenced),  0) AS silenced,
      COALESCE(SUM(accounts_frozen),    0) AS frozen,
      COALESCE(SUM(accounts_suspended), 0) AS suspended,
      COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
      COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
    FROM scanner_daily_stats${whereClause}
    GROUP BY period
    ORDER BY period DESC
  `).all(...p) as ScannerStatsHistoryRow[]
}
