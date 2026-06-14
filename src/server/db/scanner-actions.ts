import db from './client.js'
import { notify } from '../notifications/index.js'
import type {
  AccountBeforeState,
  ActionThresholds,
  ScannerAction,
  ScannerActionEntry,
} from '../../shared/scanner-action-types.js'
import { truncateDnsForStorage, type DomainDnsResult } from '../../shared/scanner-dns-types.js'

type RawScannerActionEntry = Omit<ScannerActionEntry, 'scan_reasons' | 'before_state' | 'action_thresholds' | 'source' | 'dns_data'> & {
  scan_reasons: string | null
  before_state: string | null
  action_thresholds: string | null
  source: string
  dns_data: string | null
}

function parseEntry(row: RawScannerActionEntry): ScannerActionEntry {
  return {
    ...row,
    source: row.source as 'scanner' | 'admin',
    scan_reasons: row.scan_reasons ? JSON.parse(row.scan_reasons) : null,
    before_state: row.before_state ? JSON.parse(row.before_state) : null,
    action_thresholds: row.action_thresholds ? JSON.parse(row.action_thresholds) : null,
    dns_data: row.dns_data ? JSON.parse(row.dns_data) : null,
  }
}

export interface RecordScannerActionOptions {
  instanceId: number
  accountId: string
  action: ScannerAction
  username: string | null
  score: number | null
  source?: 'scanner' | 'admin'
  reasons?: string[]
  rawScore?: number | null
  ipCountry?: string | null
  beforeState?: AccountBeforeState | null
  thresholds?: ActionThresholds | null
  actorUsername?: string | null
  dns?: DomainDnsResult | null
}

export function recordScannerAction(opts: RecordScannerActionOptions): void {
  const source = opts.source ?? 'scanner'
  const reasons = opts.reasons && opts.reasons.length > 0 ? JSON.stringify(opts.reasons) : null

  // Atomic INSERT + read-back of instance_url, so a concurrent instance delete
  // can't leave us with a row but no URL to notify against (or vice versa).
  const insertAndLookup = db.transaction((): string | null => {
    db.prepare(
      'INSERT INTO scanner_actions (instance_id, account_id, action, source, username, score, scan_reasons, raw_score, scan_ip_country, before_state, action_thresholds, actor_username, dns_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      opts.instanceId, opts.accountId, opts.action, source,
      opts.username, opts.score, reasons,
      opts.rawScore ?? null, opts.ipCountry ?? null,
      opts.beforeState ? JSON.stringify(opts.beforeState) : null,
      opts.thresholds ? JSON.stringify(opts.thresholds) : null,
      opts.actorUsername ?? null,
      opts.dns ? JSON.stringify(truncateDnsForStorage(opts.dns)) : null
    )
    const row = db.prepare('SELECT instance_url FROM instances WHERE id = ?').get(opts.instanceId) as { instance_url: string } | undefined
    return row?.instance_url ?? null
  })

  const instanceUrl = insertAndLookup()
  if (!instanceUrl) return

  // Fan out to user-configured notification channels (Slack/Discord/Zulip).
  // Fire-and-forget: failures land in last_error on each channel record.
  notify({
    kind: 'scanner_action',
    instanceId: opts.instanceId,
    instanceUrl,
    action: opts.action,
    source,
    accountId: opts.accountId,
    username: opts.username,
    score: opts.score,
    rawScore: opts.rawScore ?? null,
    reasons: opts.reasons ?? null,
    beforeState: opts.beforeState ?? null,
    thresholds: opts.thresholds ?? null,
    actorUsername: opts.actorUsername ?? null,
  })
}

export function getLatestScannerActionsByAccount(instanceId: number, accountIds: string[]): Map<string, 'silenced' | 'frozen' | 'suspended'> {
  if (accountIds.length === 0) return new Map()
  const placeholders = accountIds.map(() => '?').join(',')
  const rows = db.prepare(`
    SELECT account_id, action FROM scanner_actions
    WHERE instance_id = ? AND source = 'scanner' AND account_id IN (${placeholders})
    GROUP BY account_id
    HAVING id = MAX(id)
  `).all(instanceId, ...accountIds) as Array<{ account_id: string; action: string }>

  const map = new Map<string, 'silenced' | 'frozen' | 'suspended'>()
  for (const row of rows) {
    map.set(row.account_id, row.action as 'silenced' | 'frozen' | 'suspended')
  }
  return map
}

const NEGATIVE_ACTIONS = new Set(['silenced', 'frozen', 'suspended', 'sensitized'])

export function getActionedAccountIds(instanceId: number, accountIds: string[]): Set<string> {
  if (accountIds.length === 0) return new Set()
  const placeholders = accountIds.map(() => '?').join(',')
  const rows = db.prepare(`
    SELECT account_id, action FROM scanner_actions
    WHERE instance_id = ? AND account_id IN (${placeholders})
    GROUP BY account_id
    HAVING id = MAX(id)
  `).all(instanceId, ...accountIds) as Array<{ account_id: string; action: string }>

  const result = new Set<string>()
  for (const row of rows) {
    if (NEGATIVE_ACTIONS.has(row.action)) result.add(row.account_id)
  }
  return result
}

export function getScannerActionsForAccount(
  instanceId: number,
  accountId: string
): ScannerActionEntry[] {
  const rows = db.prepare(`
    SELECT sa.id, sa.instance_id, i.instance_url, sa.account_id, sa.action, sa.source,
           sa.username, sa.score, sa.raw_score, sa.scan_ip_country, sa.scan_reasons, sa.before_state, sa.action_thresholds, sa.actor_username, sa.actioned_at, sa.dns_data
    FROM scanner_actions sa
    JOIN instances i ON i.id = sa.instance_id
    WHERE sa.instance_id = ? AND sa.account_id = ?
    ORDER BY sa.id DESC
  `).all(instanceId, accountId) as RawScannerActionEntry[]
  return rows.map(parseEntry)
}

export function getScannerActionLog(
  instanceId: number,
  limit: number,
  offset: number
): { entries: ScannerActionEntry[]; total: number } {
  const { count } = db.prepare(
    'SELECT COUNT(*) as count FROM scanner_actions WHERE instance_id = ?'
  ).get(instanceId) as { count: number }

  const rows = db.prepare(`
    SELECT sa.id, sa.instance_id, i.instance_url, sa.account_id, sa.action, sa.source,
           sa.username, sa.score, sa.raw_score, sa.scan_ip_country, sa.scan_reasons, sa.before_state, sa.action_thresholds, sa.actor_username, sa.actioned_at, sa.dns_data
    FROM scanner_actions sa
    JOIN instances i ON i.id = sa.instance_id
    WHERE sa.instance_id = ?
    ORDER BY sa.id DESC
    LIMIT ? OFFSET ?
  `).all(instanceId, limit, offset) as RawScannerActionEntry[]

  return { entries: rows.map(parseEntry), total: count }
}
