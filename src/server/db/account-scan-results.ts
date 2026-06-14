import db from './client.js'
import { truncateDnsForStorage, type DomainDnsResult } from '../../shared/scanner-dns-types.js'

export type PredictedAction = 'none' | 'silenced' | 'frozen' | 'suspended'

export interface AccountStatus {
  suspended: boolean
  silenced: boolean
  disabled: boolean
  approved: boolean
  confirmed: boolean
}

export interface AccountScanResult {
  instance_id: number
  account_id: string
  scan_run_id: number
  username: string | null
  score: number
  raw_score: number
  reasons: string[]
  predicted_action: PredictedAction
  did_action: boolean
  account_status: AccountStatus
  scanned_at: number
  scan_ip_country: string | null
  dns: DomainDnsResult | null
}

export interface UpsertAccountScanResultOptions {
  instanceId: number
  accountId: string
  scanRunId: number
  username: string | null
  score: number
  rawScore: number
  reasons: string[]
  predictedAction: PredictedAction
  didAction: boolean
  accountStatus: AccountStatus
  ipCountryCode?: string | null
  dns: DomainDnsResult | null
}

export function upsertAccountScanResult(opts: UpsertAccountScanResultOptions): void {
  const reasons = opts.reasons.length > 0 ? JSON.stringify(opts.reasons) : null
  const dns = opts.dns ? JSON.stringify(truncateDnsForStorage(opts.dns)) : null
  const s = opts.accountStatus
  db.prepare(`
    INSERT INTO account_scan_results
      (instance_id, account_id, scan_run_id, username, score, raw_score, reasons, predicted_action, did_action,
       acc_suspended, acc_silenced, acc_disabled, acc_approved, acc_confirmed, scanned_at, scan_ip_country, dns_data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch(), ?, ?)
    ON CONFLICT (instance_id, account_id) DO UPDATE SET
      scan_run_id = excluded.scan_run_id,
      username = excluded.username,
      score = excluded.score,
      raw_score = excluded.raw_score,
      reasons = excluded.reasons,
      predicted_action = excluded.predicted_action,
      did_action = excluded.did_action,
      acc_suspended = excluded.acc_suspended,
      acc_silenced = excluded.acc_silenced,
      acc_disabled = excluded.acc_disabled,
      acc_approved = excluded.acc_approved,
      acc_confirmed = excluded.acc_confirmed,
      scanned_at = excluded.scanned_at,
      scan_ip_country = excluded.scan_ip_country,
      dns_data = excluded.dns_data
  `).run(
    opts.instanceId, opts.accountId, opts.scanRunId, opts.username,
    opts.score, opts.rawScore, reasons,
    opts.predictedAction, opts.didAction ? 1 : 0,
    s.suspended ? 1 : 0, s.silenced ? 1 : 0, s.disabled ? 1 : 0,
    s.approved ? 1 : 0, s.confirmed ? 1 : 0,
    opts.ipCountryCode ?? null,
    dns,
  )
}

// Delete a single (instance, account) row. Used when an admin rejects a
// pending account from the panel — the underlying Mastodon account is gone
// and we don't want a phantom row to come back on the next page reload.
export function deleteAccountScanResult(instanceId: number, accountId: string): number {
  return db.prepare(
    'DELETE FROM account_scan_results WHERE instance_id = ? AND account_id = ?'
  ).run(instanceId, accountId).changes
}

// Drop every row for this instance whose scan_run_id doesn't match the just-
// completed run. Accounts that disappeared from the scan window vanish from
// the stored results — by design, we only keep the latest full snapshot.
export function pruneAccountScanResults(instanceId: number, currentScanRunId: number): number {
  return db.prepare(
    'DELETE FROM account_scan_results WHERE instance_id = ? AND scan_run_id != ?'
  ).run(instanceId, currentScanRunId).changes
}

interface RawRow {
  instance_id: number
  account_id: string
  scan_run_id: number
  username: string | null
  score: number
  raw_score: number
  reasons: string | null
  predicted_action: PredictedAction
  did_action: number
  acc_suspended: number
  acc_silenced: number
  acc_disabled: number
  acc_approved: number
  acc_confirmed: number
  scanned_at: number
  scan_ip_country: string | null
  dns_data: string | null
}

function rowToResult(r: RawRow): AccountScanResult {
  return {
    instance_id: r.instance_id,
    account_id: r.account_id,
    scan_run_id: r.scan_run_id,
    username: r.username,
    score: r.score,
    raw_score: r.raw_score,
    reasons: r.reasons ? (JSON.parse(r.reasons) as string[]) : [],
    predicted_action: r.predicted_action,
    did_action: Boolean(r.did_action),
    account_status: {
      suspended: Boolean(r.acc_suspended),
      silenced: Boolean(r.acc_silenced),
      disabled: Boolean(r.acc_disabled),
      approved: Boolean(r.acc_approved),
      confirmed: Boolean(r.acc_confirmed),
    },
    scanned_at: r.scanned_at,
    scan_ip_country: r.scan_ip_country,
    dns: r.dns_data ? (JSON.parse(r.dns_data) as DomainDnsResult) : null,
  }
}

export function getAccountScanResult(instanceId: number, accountId: string): AccountScanResult | null {
  const row = db.prepare(
    'SELECT * FROM account_scan_results WHERE instance_id = ? AND account_id = ?'
  ).get(instanceId, accountId) as RawRow | undefined
  return row ? rowToResult(row) : null
}

export function getAccountScanResults(instanceId: number): AccountScanResult[] {
  const rows = db.prepare(
    'SELECT * FROM account_scan_results WHERE instance_id = ? ORDER BY scanned_at DESC'
  ).all(instanceId) as RawRow[]
  return rows.map(rowToResult)
}
