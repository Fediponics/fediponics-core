import { dbClient } from './client.js'
import { notify } from '../notifications/index.js'
import type {
  AccountBeforeState,
  ActionThresholds,
  ScannerAction,
  ScannerActionEntry,
  ScannerActionTrigger,
  ScoredSignal,
} from '../../shared/scanner-action-types.js'
import { truncateDnsForStorage, type DomainDnsResult } from '../../shared/scanner-dns-types.js'
import type { IpReputationResult, EmailReputationResult } from '../../shared/scanner-reputation-types.js'

type RawScannerActionEntry = Omit<ScannerActionEntry, 'scan_reasons' | 'scan_signals' | 'before_state' | 'action_thresholds' | 'source' | 'trigger' | 'dns_data' | 'ip_reputation_data' | 'email_reputation_data'> & {
  scan_reasons: string | null
  scan_signals: string | null
  before_state: string | null
  action_thresholds: string | null
  source: string
  trigger: string | null
  dns_data: string | null
  ip_reputation_data: string | null
  email_reputation_data: string | null
}

function parseEntry(row: RawScannerActionEntry): ScannerActionEntry {
  return {
    ...row,
    source: row.source as 'scanner' | 'admin',
    trigger: row.trigger as ScannerActionTrigger | null,
    scan_reasons: row.scan_reasons ? JSON.parse(row.scan_reasons) : null,
    scan_signals: row.scan_signals ? JSON.parse(row.scan_signals) : null,
    before_state: row.before_state ? JSON.parse(row.before_state) : null,
    action_thresholds: row.action_thresholds ? JSON.parse(row.action_thresholds) : null,
    dns_data: row.dns_data ? JSON.parse(row.dns_data) : null,
    ip_reputation_data: row.ip_reputation_data ? JSON.parse(row.ip_reputation_data) : null,
    email_reputation_data: row.email_reputation_data ? JSON.parse(row.email_reputation_data) : null,
  }
}

export interface RecordScannerActionOptions {
  instanceId: string
  accountId: string
  action: ScannerAction
  username: string | null
  score: number | null
  source?: 'scanner' | 'admin'
  // What kicked off the scan run; only meaningful for source:'scanner'.
  trigger?: ScannerActionTrigger | null
  reasons?: string[]
  signals?: ScoredSignal[]
  rawScore?: number | null
  ipCountry?: string | null
  beforeState?: AccountBeforeState | null
  thresholds?: ActionThresholds | null
  actorUsername?: string | null
  dns?: DomainDnsResult | null
  ipReputation?: IpReputationResult | null
  emailReputation?: EmailReputationResult | null
  // Set false to skip firing notification channels (e.g. for retrospective
  // reconciliation records where the action already happened in Mastodon).
  notify?: boolean
}

export async function recordScannerAction(opts: RecordScannerActionOptions): Promise<void> {
  const source = opts.source ?? 'scanner'
  const reasons = opts.reasons && opts.reasons.length > 0 ? JSON.stringify(opts.reasons) : null
  const signals = opts.signals && opts.signals.length > 0 ? JSON.stringify(opts.signals) : null

  // Atomic INSERT + read-back of instance_url, so a concurrent instance delete
  // can't leave us with a row but no URL to notify against (or vice versa).
  const instanceUrl = await dbClient.transaction((tx): string | null => {
    tx.run(
      `INSERT INTO scanner_actions
        (instance_id, account_id, action, source, trigger, username, score, scan_reasons, scan_signals, raw_score,
         scan_ip_country, before_state, action_thresholds, actor_username, dns_data, ip_reputation_data, email_reputation_data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        opts.instanceId, opts.accountId, opts.action, source, opts.trigger ?? null,
        opts.username, opts.score, reasons, signals,
        opts.rawScore ?? null, opts.ipCountry ?? null,
        opts.beforeState ? JSON.stringify(opts.beforeState) : null,
        opts.thresholds ? JSON.stringify(opts.thresholds) : null,
        opts.actorUsername ?? null,
        opts.dns ? JSON.stringify(truncateDnsForStorage(opts.dns)) : null,
        opts.ipReputation ? JSON.stringify(opts.ipReputation) : null,
        opts.emailReputation ? JSON.stringify(opts.emailReputation) : null,
      ]
    )
    const row = tx.get<{ instance_url: string }>('SELECT instance_url FROM instances WHERE id = ?', [opts.instanceId])
    return row?.instance_url ?? null
  })

  if (!instanceUrl) return

  if (opts.notify === false) return

  // Fan out to user-configured notification channels (Slack/Discord/Zulip).
  // Fire-and-forget: failures land in last_error on each channel record.
  void notify({
    kind: 'scanner_action',
    instanceId: opts.instanceId,
    instanceUrl,
    action: opts.action,
    source,
    trigger: opts.trigger ?? null,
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

export async function getLatestScannerActionsByAccount(instanceId: string, accountIds: string[]): Promise<Map<string, 'silenced' | 'frozen' | 'suspended'>> {
  if (accountIds.length === 0) return new Map()
  const placeholders = accountIds.map(() => '?').join(',')
  const rows = await dbClient.all<{ account_id: string; action: string }>(`
    SELECT account_id, action FROM scanner_actions
    WHERE instance_id = ? AND source = 'scanner' AND account_id IN (${placeholders})
    GROUP BY account_id
    HAVING id = MAX(id)
  `, [instanceId, ...accountIds])

  const map = new Map<string, 'silenced' | 'frozen' | 'suspended'>()
  for (const row of rows) {
    // A reject (account deleted) or an approve leaves no restriction to see reversed.
    if (row.action === 'rejected' || row.action === 'approved') continue
    map.set(row.account_id, row.action as 'silenced' | 'frozen' | 'suspended')
  }
  return map
}

// Whether the account's latest logged action is the scanner's own approve.
export async function approvedByScanner(instanceId: string, accountId: string): Promise<boolean> {
  const latest = (await getLatestActionsByAccount(instanceId, [accountId])).get(accountId)
  return latest?.action === 'approved' && latest.source === 'scanner'
}

const NEGATIVE_ACTIONS = new Set(['silenced', 'frozen', 'suspended', 'sensitized'])

export async function getActionedAccountIds(instanceId: string, accountIds: string[]): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set()
  const placeholders = accountIds.map(() => '?').join(',')
  const rows = await dbClient.all<{ account_id: string; action: string }>(`
    SELECT account_id, action FROM scanner_actions
    WHERE instance_id = ? AND account_id IN (${placeholders})
    GROUP BY account_id
    HAVING id = MAX(id)
  `, [instanceId, ...accountIds])

  const result = new Set<string>()
  for (const row of rows) {
    if (NEGATIVE_ACTIONS.has(row.action)) result.add(row.account_id)
  }
  return result
}

// The newest action id for the instance, or 0. A mark to compare later rows against.
export async function getLatestScannerActionId(instanceId: string): Promise<number> {
  const row = await dbClient.get<{ id: number | null }>(
    'SELECT MAX(id) AS id FROM scanner_actions WHERE instance_id = ?', [instanceId]
  )
  return row?.id ?? 0
}

// Accounts suspended, silenced or frozen (by anyone) in a row after `afterId`;
// with `anyAction`, accounts with any row after it.
export async function getAccountsActionedAfter(
  instanceId: string, afterId: number, accountIds: string[], { anyAction = false } = {},
): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set()
  const placeholders = accountIds.map(() => '?').join(',')
  const actionFilter = anyAction ? '' : `AND action IN ('suspended', 'silenced', 'frozen')`
  const rows = await dbClient.all<{ account_id: string }>(`
    SELECT DISTINCT account_id FROM scanner_actions
    WHERE instance_id = ? AND id > ? ${actionFilter}
      AND account_id IN (${placeholders})
  `, [instanceId, afterId, ...accountIds])
  return new Set(rows.map((r) => r.account_id))
}

// Lightweight existence check — avoids the JOIN + column fetch + JSON parsing
// that getScannerActionsForAccount does for callers that only need a boolean.
export async function hasScannerActionForAccount(instanceId: string, accountId: string): Promise<boolean> {
  const row = await dbClient.get(
    'SELECT 1 FROM scanner_actions WHERE instance_id = ? AND account_id = ? LIMIT 1', [instanceId, accountId]
  )
  return row !== undefined
}

// sinceTimestamp (unix seconds), when given, restricts results to a
// plan-based window — a display-only restriction that deletes nothing
// (see entitlements-hooks.ts's actionLogRetentionDays).
export async function getScannerActionsForAccount(
  instanceId: string,
  accountId: string,
  sinceTimestamp?: number
): Promise<ScannerActionEntry[]> {
  const rows = await dbClient.all<RawScannerActionEntry>(`
    SELECT sa.id, sa.instance_id, i.instance_url, sa.account_id, sa.action, sa.source, sa.trigger,
           sa.username, sa.score, sa.raw_score, sa.scan_ip_country, sa.scan_reasons, sa.scan_signals, sa.before_state, sa.action_thresholds, sa.actor_username, sa.actioned_at, sa.dns_data, sa.ip_reputation_data, sa.email_reputation_data
    FROM scanner_actions sa
    JOIN instances i ON i.id = sa.instance_id
    WHERE sa.instance_id = ? AND sa.account_id = ?
      ${sinceTimestamp != null ? 'AND sa.actioned_at >= ?' : ''}
    ORDER BY sa.id DESC
  `, sinceTimestamp != null ? [instanceId, accountId, sinceTimestamp] : [instanceId, accountId])
  return rows.map(parseEntry)
}

// Returns the latest scanner_actions entry for each account, regardless of
// source. Used to avoid re-recording manual admin actions we already observed.
export async function getLatestActionsByAccount(
  instanceId: string,
  accountIds: string[]
): Promise<Map<string, { action: ScannerAction; source: 'scanner' | 'admin' }>> {
  if (accountIds.length === 0) return new Map()
  const placeholders = accountIds.map(() => '?').join(',')
  const rows = await dbClient.all<{ account_id: string; action: string; source: string }>(`
    SELECT account_id, action, source FROM scanner_actions
    WHERE instance_id = ? AND account_id IN (${placeholders})
    GROUP BY account_id
    HAVING id = MAX(id)
  `, [instanceId, ...accountIds])

  const map = new Map<string, { action: ScannerAction; source: 'scanner' | 'admin' }>()
  for (const row of rows) {
    map.set(row.account_id, {
      action: row.action as ScannerAction,
      source: row.source as 'scanner' | 'admin',
    })
  }
  return map
}

// sinceTimestamp (unix seconds), when given, restricts results to a
// plan-based window — a display-only restriction that deletes nothing
// (see entitlements-hooks.ts's actionLogRetentionDays).
export async function getScannerActionLog(
  instanceId: string,
  limit: number,
  offset: number,
  sinceTimestamp?: number
): Promise<{ entries: ScannerActionEntry[]; total: number }> {
  const sinceClause = sinceTimestamp != null ? 'AND actioned_at >= ?' : ''
  const sinceArgs = sinceTimestamp != null ? [sinceTimestamp] : []

  const { count } = (await dbClient.get<{ count: number }>(
    `SELECT COUNT(*) as count FROM scanner_actions WHERE instance_id = ? ${sinceClause}`, [instanceId, ...sinceArgs]
  ))!

  const rows = await dbClient.all<RawScannerActionEntry>(`
    SELECT sa.id, sa.instance_id, i.instance_url, sa.account_id, sa.action, sa.source, sa.trigger,
           sa.username, sa.score, sa.raw_score, sa.scan_ip_country, sa.scan_reasons, sa.scan_signals, sa.before_state, sa.action_thresholds, sa.actor_username, sa.actioned_at, sa.dns_data, sa.ip_reputation_data, sa.email_reputation_data
    FROM scanner_actions sa
    JOIN instances i ON i.id = sa.instance_id
    WHERE sa.instance_id = ? ${sinceTimestamp != null ? 'AND sa.actioned_at >= ?' : ''}
    ORDER BY sa.id DESC
    LIMIT ? OFFSET ?
  `, [instanceId, ...sinceArgs, limit, offset])

  return { entries: rows.map(parseEntry), total: count }
}
