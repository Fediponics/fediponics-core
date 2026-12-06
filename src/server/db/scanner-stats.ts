import db from './client.js'
import { SIGNAL_LABELS } from '../../shared/scanner-signal-labels.js'

export interface ScannerStatsPeriod {
  runs: number
  checked: number
  actioned: number
  silenced: number
  frozen: number
  suspended: number
  rejected: number
  approved: number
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
    COALESCE(SUM(accounts_rejected),  0) as rejected,
    COALESCE(SUM(accounts_approved),  0) as approved,
    COALESCE(SUM(ipqs_api_calls),     0) as ipqs_api_calls,
    COALESCE(SUM(ipqs_cache_hits),    0) as ipqs_cache_hits
  FROM scanner_daily_stats
  WHERE instance_id = ?`

export function getScannerStats(instanceId: string): ScannerStats {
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

export function getScannerStatsByDay(instanceId: string, year: number, month: number): ScannerStatsHistoryRow[] {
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
      accounts_rejected                 AS rejected,
      accounts_approved                 AS approved,
      ipqs_api_calls,
      ipqs_cache_hits
    FROM scanner_daily_stats
    WHERE instance_id = ? AND date LIKE ?
    ORDER BY date ASC
  `).all(instanceId, prefix + '%') as ScannerStatsHistoryRow[]
}

export function getScannerStatsByMonth(instanceId: string, year: number): ScannerStatsHistoryRow[] {
  return db.prepare(`
    SELECT
      strftime('%Y-%m', date)           AS period,
      COALESCE(SUM(runs),               0) AS runs,
      COALESCE(SUM(accounts_checked),   0) AS checked,
      COALESCE(SUM(accounts_actioned),  0) AS actioned,
      COALESCE(SUM(accounts_silenced),  0) AS silenced,
      COALESCE(SUM(accounts_frozen),    0) AS frozen,
      COALESCE(SUM(accounts_suspended), 0) AS suspended,
      COALESCE(SUM(accounts_rejected),  0) AS rejected,
      COALESCE(SUM(accounts_approved),  0) AS approved,
      COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
      COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
    FROM scanner_daily_stats
    WHERE instance_id = ? AND date LIKE ?
    GROUP BY period
    ORDER BY period ASC
  `).all(instanceId, `${year}-%`) as ScannerStatsHistoryRow[]
}

export function getScannerStatsHistory(instanceId: string, groupBy: 'month' | 'year'): ScannerStatsHistoryRow[] {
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
      COALESCE(SUM(accounts_rejected),  0) AS rejected,
      COALESCE(SUM(accounts_approved),  0) AS approved,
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
    COALESCE(SUM(accounts_rejected),  0) AS rejected,
    COALESCE(SUM(accounts_approved),  0) AS approved,
    COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
    COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
  FROM scanner_daily_stats
  WHERE 1=1`

export function getAppScannerStats(instanceId?: string): ScannerStats {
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

export function getAppScannerStatsByDay(instanceId: string | undefined, year: number, month: number): ScannerStatsHistoryRow[] {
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
      COALESCE(SUM(accounts_rejected),  0) AS rejected,
      COALESCE(SUM(accounts_approved),  0) AS approved,
      COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
      COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
    FROM scanner_daily_stats
    WHERE date LIKE ?${idf}
    GROUP BY date
    ORDER BY date ASC
  `).all(...p) as ScannerStatsHistoryRow[]
}

export function getAppScannerStatsByMonth(instanceId: string | undefined, year: number): ScannerStatsHistoryRow[] {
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
      COALESCE(SUM(accounts_rejected),  0) AS rejected,
      COALESCE(SUM(accounts_approved),  0) AS approved,
      COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
      COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
    FROM scanner_daily_stats
    WHERE date LIKE ?${idf}
    GROUP BY period
    ORDER BY period ASC
  `).all(...p) as ScannerStatsHistoryRow[]
}

export interface ReasonCount {
  // Human-readable signal label (already resolved from the stable key).
  reason: string
  count: number
  // Sum of the signal's score across those accounts (variable-score signals included).
  points: number
}

export interface ReasonCountsResult {
  counts: ReasonCount[]
  debug: { total_actioned: number; has_signals: number }
}

// Rows in scanner_action_monthly_totals that aren't a signal key. Signal
// keys never start with '*'.
const TOTAL_ACTIONED = '*actioned'
const TOTAL_WITH_SIGNALS = '*with_signals'

const NEGATIVE_ACTION_SQL = "('silenced', 'frozen', 'suspended', 'sensitized')"

// For `scanner_actions sa, json_each(SIGNALS_ARRAY_SQL) AS r`: a record whose
// scan_signals is not a JSON array reads as having no signals, and an entry
// that is not an object as having no key, so one bad record can't fail the
// whole query.
const SIGNALS_ARRAY_SQL = "CASE WHEN json_valid(sa.scan_signals) AND json_type(sa.scan_signals) = 'array' THEN sa.scan_signals ELSE '[]' END"
const SIGNAL_KEY_SQL = "CASE WHEN r.type = 'object' THEN r.value ->> 'key' END"
// A missing or non-numeric score counts as 0 points. Nested so json_type never
// sees a non-object entry (AND has no guaranteed evaluation order).
const SIGNAL_SCORE_SQL = "CASE WHEN r.type != 'object' THEN 0 WHEN json_type(r.value, '$.score') IN ('integer', 'real') THEN r.value ->> 'score' ELSE 0 END"

// Deletes action records older than the cutoff, first adding them to the
// monthly totals so the signal breakdown still covers that period. The
// totals name no account: an instance, a month, a signal, a count and points.
export function rollUpAndDeleteScannerActions(cutoffUnixSeconds: number): void {
  const month = "strftime('%Y-%m', sa.actioned_at, 'unixepoch')"
  const add = (select: string) => db.prepare(`
    INSERT INTO scanner_action_monthly_totals (instance_id, month, reason, count, points)
    ${select}
    ON CONFLICT (instance_id, month, reason) DO UPDATE SET count = count + excluded.count, points = points + excluded.points
  `).run(cutoffUnixSeconds)
  db.transaction(() => {
    add(`SELECT sa.instance_id, ${month}, ${SIGNAL_KEY_SQL}, COUNT(*), TOTAL(${SIGNAL_SCORE_SQL})
         FROM scanner_actions sa, json_each(${SIGNALS_ARRAY_SQL}) AS r
         WHERE sa.action IN ${NEGATIVE_ACTION_SQL} AND sa.actioned_at < ?
           AND ${SIGNAL_KEY_SQL} IS NOT NULL
         GROUP BY 1, 2, 3`)
    add(`SELECT sa.instance_id, ${month}, '${TOTAL_ACTIONED}', COUNT(*), 0
         FROM scanner_actions sa WHERE sa.action IN ${NEGATIVE_ACTION_SQL} AND sa.actioned_at < ? GROUP BY 1, 2`)
    add(`SELECT sa.instance_id, ${month}, '${TOTAL_WITH_SIGNALS}', COUNT(*), 0
         FROM scanner_actions sa
         WHERE sa.action IN ${NEGATIVE_ACTION_SQL} AND sa.actioned_at < ? AND sa.scan_signals IS NOT NULL GROUP BY 1, 2`)
    db.prepare('DELETE FROM scanner_actions WHERE actioned_at < ?').run(cutoffUnixSeconds)
  })()
}

// Optional calendar window over actioned_at (unix seconds): a specific month
// ({ year, month }), a whole year ({ year }), or all time ({}).
export interface ReasonCountsWindow {
  year?: number
  month?: number
  // Which total ranks the signals (and so decides the top-N cutoff).
  sort?: ReasonCountsSort
}

export type ReasonCountsSort = 'count' | 'points'

export function getAppScannerReasonCounts(
  instanceId?: string,
  window: ReasonCountsWindow = {},
  limit = 25,
): ReasonCountsResult {
  // Resolve the calendar window to a [start, start+step) range in UTC,
  // the same basis actioned_at is stored in. `step` is a fixed literal,
  // never user input, so it's safe to inline. Inputs are guarded so an
  // out-of-range value can't form an invalid date string.
  const validYear = window.year != null && Number.isInteger(window.year) && window.year >= 2000 && window.year <= 3000
  const validMonth = window.month != null && Number.isInteger(window.month) && window.month >= 1 && window.month <= 12
  let start: string | null = null
  let step: '+1 month' | '+1 year' | null = null
  if (validYear && validMonth) {
    start = `${window.year}-${String(window.month).padStart(2, '0')}-01`
    step = '+1 month'
  } else if (validYear) {
    start = `${window.year}-01-01`
    step = '+1 year'
  }

  // Shared WHERE tail (instance filter + time window) for a given column
  // prefix, so the debug and counts queries stay in sync.
  const buildWhere = (col: string, instCol: string): { sql: string; params: unknown[] } => {
    const clauses: string[] = []
    const params: unknown[] = []
    if (instanceId != null) { clauses.push(`${instCol} = ?`); params.push(instanceId) }
    if (start && step) {
      clauses.push(`${col} >= unixepoch(?) AND ${col} < unixepoch(?, '${step}')`)
      params.push(start, start)
    }
    return { sql: clauses.length ? ' AND ' + clauses.join(' AND ') : '', params }
  }

  // The same window over the monthly totals kept for deleted records.
  const totalsWhere = (): { sql: string; params: unknown[] } => {
    const clauses: string[] = []
    const params: unknown[] = []
    if (instanceId != null) { clauses.push('instance_id = ?'); params.push(instanceId) }
    if (validYear && validMonth) { clauses.push('month = ?'); params.push(start!.slice(0, 7)) }
    else if (validYear) { clauses.push('month BETWEEN ? AND ?'); params.push(`${window.year}-01`, `${window.year}-12`) }
    return { sql: clauses.length ? ' WHERE ' + clauses.join(' AND ') : '', params }
  }
  const kept = totalsWhere()
  const keptRows = db.prepare(
    `SELECT reason, SUM(count) AS count, TOTAL(points) AS points FROM scanner_action_monthly_totals${kept.sql} GROUP BY reason`
  ).all(...kept.params) as ReasonCount[]
  const keptTotals = new Map(keptRows.map(r => [r.reason, r.count]))

  const dbg = buildWhere('actioned_at', 'instance_id')
  const debug = db.prepare(`
    SELECT COUNT(*) AS total_actioned,
           COUNT(scan_signals) AS has_signals
    FROM scanner_actions
    WHERE action IN ${NEGATIVE_ACTION_SQL}${dbg.sql}
  `).get(...dbg.params) as { total_actioned: number; has_signals: number }
  debug.total_actioned += keptTotals.get(TOTAL_ACTIONED) ?? 0
  debug.has_signals += keptTotals.get(TOTAL_WITH_SIGNALS) ?? 0

  // Count structured signals across negative actions, grouped by the
  // stable `key` (no string parsing, no fragmentation from variable
  // domains/scores). No SQL LIMIT: keys are mapped to labels and merged
  // BELOW, so top-N is taken after that merge.
  const cnt = buildWhere('sa.actioned_at', 'sa.instance_id')
  const byKey = db.prepare(`
    SELECT ${SIGNAL_KEY_SQL} AS reason,
           COUNT(*) AS count,
           TOTAL(${SIGNAL_SCORE_SQL}) AS points
    FROM scanner_actions sa,
         json_each(${SIGNALS_ARRAY_SQL}) AS r
    WHERE sa.action IN ${NEGATIVE_ACTION_SQL}${cnt.sql}
    AND ${SIGNAL_KEY_SQL} IS NOT NULL
    GROUP BY reason
  `).all(...cnt.params) as ReasonCount[]

  // Resolve each key to its label and merge counts that share one (e.g. a couple
  // of legacy keys the resolver couldn't place collapsing onto a machine label),
  // then rank and take the top-N — done after the merge so the cutoff is correct.
  const byLabel = new Map<string, ReasonCount>()
  for (const row of keptRows) {
    if (row.reason !== TOTAL_ACTIONED && row.reason !== TOTAL_WITH_SIGNALS) byKey.push(row)
  }
  for (const { reason, count, points } of byKey) {
    const label = SIGNAL_LABELS[reason as keyof typeof SIGNAL_LABELS] ?? reason
    const prev = byLabel.get(label)
    byLabel.set(label, { reason: label, count: (prev?.count ?? 0) + count, points: (prev?.points ?? 0) + points })
  }
  const [sortKey, tieKey] = window.sort === 'points' ? ['points', 'count'] as const : ['count', 'points'] as const
  const counts = [...byLabel.values()]
    .sort((a, b) => b[sortKey] - a[sortKey] || b[tieKey] - a[tieKey])
    .slice(0, limit)

  return { counts, debug }
}

export function getAppScannerStatsHistory(instanceId: string | undefined, groupBy: 'month' | 'year'): ScannerStatsHistoryRow[] {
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
      COALESCE(SUM(accounts_rejected),  0) AS rejected,
      COALESCE(SUM(accounts_approved),  0) AS approved,
      COALESCE(SUM(ipqs_api_calls),     0) AS ipqs_api_calls,
      COALESCE(SUM(ipqs_cache_hits),    0) AS ipqs_cache_hits
    FROM scanner_daily_stats${whereClause}
    GROUP BY period
    ORDER BY period DESC
  `).all(...p) as ScannerStatsHistoryRow[]
}
