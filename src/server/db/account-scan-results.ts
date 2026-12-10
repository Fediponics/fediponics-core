import db, { dbClient } from './client.js'
import { truncateDnsForStorage, type DomainDnsResult } from '../../shared/scanner-dns-types.js'
import type { IpReputationResult, EmailReputationResult } from '../../shared/scanner-reputation-types.js'
import { nowUnix } from './time.js'

export type PredictedAction = 'none' | 'silenced' | 'frozen' | 'suspended' | 'rejected' | 'approved'

export interface AccountStatus {
  suspended: boolean
  silenced: boolean
  disabled: boolean
  approved: boolean
  confirmed: boolean
}

export interface AccountScanResult {
  instance_id: string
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
  invite_request: string | null
  dns: DomainDnsResult | null
  ip_reputation: IpReputationResult | null
  email_reputation: EmailReputationResult | null
}

export interface UpsertAccountScanResultOptions {
  instanceId: string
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
  inviteRequest: string | null
  dns: DomainDnsResult | null
  ipReputation?: IpReputationResult | null
  emailReputation?: EmailReputationResult | null
  scannedAt?: number  // a row carried forward keeps the time it was scored
}

// Synchronous core, safe to call from inside a db.transaction() callback
// (e.g. commitScanSnapshot's) — better-sqlite3 requires those to stay plain
// synchronous functions, and calling the async wrapper below from inside one
// would swallow any thrown error as a discarded promise rejection instead of
// a real exception that triggers rollback.
function upsertAccountScanResultSync(opts: UpsertAccountScanResultOptions): void {
  const reasons = opts.reasons.length > 0 ? JSON.stringify(opts.reasons) : null
  const dns = opts.dns ? JSON.stringify(truncateDnsForStorage(opts.dns)) : null
  const ipReputation = opts.ipReputation ? JSON.stringify(opts.ipReputation) : null
  const emailReputation = opts.emailReputation ? JSON.stringify(opts.emailReputation) : null
  const s = opts.accountStatus
  db.prepare(`
    INSERT INTO account_scan_results
      (instance_id, account_id, scan_run_id, username, score, raw_score, reasons, predicted_action, did_action,
       acc_suspended, acc_silenced, acc_disabled, acc_approved, acc_confirmed, scanned_at, scan_ip_country, invite_request,
       dns_data, ip_reputation_data, email_reputation_data)
    VALUES (@instance_id, @account_id, @scan_run_id, @username, @score, @raw_score, @reasons, @predicted_action, @did_action,
      @acc_suspended, @acc_silenced, @acc_disabled, @acc_approved, @acc_confirmed, @scanned_at, @scan_ip_country, @invite_request,
      @dns_data, @ip_reputation_data, @email_reputation_data)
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
      invite_request = excluded.invite_request,
      dns_data = excluded.dns_data,
      ip_reputation_data = excluded.ip_reputation_data,
      email_reputation_data = excluded.email_reputation_data
  `).run({
    instance_id: opts.instanceId,
    account_id: opts.accountId,
    scan_run_id: opts.scanRunId,
    username: opts.username,
    score: opts.score,
    raw_score: opts.rawScore,
    reasons,
    predicted_action: opts.predictedAction,
    did_action: opts.didAction ? 1 : 0,
    acc_suspended: s.suspended ? 1 : 0,
    acc_silenced: s.silenced ? 1 : 0,
    acc_disabled: s.disabled ? 1 : 0,
    acc_approved: s.approved ? 1 : 0,
    acc_confirmed: s.confirmed ? 1 : 0,
    scanned_at: opts.scannedAt ?? nowUnix(),
    scan_ip_country: opts.ipCountryCode ?? null,
    invite_request: opts.inviteRequest ?? null,
    dns_data: dns,
    ip_reputation_data: ipReputation,
    email_reputation_data: emailReputation,
  })
}

export async function upsertAccountScanResult(opts: UpsertAccountScanResultOptions): Promise<void> {
  upsertAccountScanResultSync(opts)
}

// Delete a single (instance, account) row. Used when an admin rejects a
// pending account from the panel — the underlying Mastodon account is gone
// and we don't want a phantom row to come back on the next page reload.
export async function deleteAccountScanResult(instanceId: string, accountId: string): Promise<number> {
  return (await dbClient.run(
    'DELETE FROM account_scan_results WHERE instance_id = ? AND account_id = ?', [instanceId, accountId]
  )).changes
}

// Drop every row for this instance whose scan_run_id doesn't match the just-
// completed run. Accounts that disappeared from the scan window vanish from
// the stored results — by design, we only keep the latest full snapshot.
function pruneAccountScanResultsSync(instanceId: string, currentScanRunId: number): number {
  return db.prepare(
    'DELETE FROM account_scan_results WHERE instance_id = ? AND scan_run_id != ?'
  ).run(instanceId, currentScanRunId).changes
}

export async function pruneAccountScanResults(instanceId: string, currentScanRunId: number): Promise<number> {
  return pruneAccountScanResultsSync(instanceId, currentScanRunId)
}

// Atomically write all scan results for a completed run and prune stale rows
// from prior runs in one transaction, minimising event-loop blocking time.
//
// The transaction callback below calls the *Sync helpers directly, not the
// async-wrapped exported functions — better-sqlite3 requires the callback to
// stay a plain synchronous function, and calling the async wrappers with
// `void` would swallow any thrown error as a discarded promise rejection
// instead of a real exception that triggers rollback (data loss risk: a
// failed upsert would still let the prune step delete that account's prior
// row). Calling the Sync helpers keeps exceptions real and atomicity intact.
export async function commitScanSnapshot(
  results: UpsertAccountScanResultOptions[],
  instanceId: string,
  scanRunId: number,
): Promise<void> {
  await dbClient.transaction(() => {
    for (const opts of results) {
      upsertAccountScanResultSync(opts)
    }
    pruneAccountScanResultsSync(instanceId, scanRunId)
  })
}

interface RawRow {
  instance_id: string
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
  invite_request: string | null
  dns_data: string | null
  ip_reputation_data: string | null
  email_reputation_data: string | null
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
    invite_request: r.invite_request,
    dns: r.dns_data ? (JSON.parse(r.dns_data) as DomainDnsResult) : null,
    ip_reputation: r.ip_reputation_data ? (JSON.parse(r.ip_reputation_data) as IpReputationResult) : null,
    email_reputation: r.email_reputation_data ? (JSON.parse(r.email_reputation_data) as EmailReputationResult) : null,
  }
}

export async function getAccountScanResult(instanceId: string, accountId: string): Promise<AccountScanResult | null> {
  const row = await dbClient.get<RawRow>(
    'SELECT * FROM account_scan_results WHERE instance_id = ? AND account_id = ?', [instanceId, accountId]
  )
  return row ? rowToResult(row) : null
}

// Each account's status as of the scan that last stored it.
export async function getStoredAccountStatuses(instanceId: string, accountIds: string[]): Promise<Map<string, AccountStatus>> {
  const stored = await getStoredAccountScanResults(instanceId, accountIds)
  return new Map([...stored].map(([id, r]) => [id, r.account_status]))
}

export async function getStoredAccountScanResults(instanceId: string, accountIds: string[]): Promise<Map<string, AccountScanResult>> {
  if (accountIds.length === 0) return new Map()
  const placeholders = accountIds.map(() => '?').join(',')
  const rows = await dbClient.all<RawRow>(
    `SELECT * FROM account_scan_results WHERE instance_id = ? AND account_id IN (${placeholders})`, [instanceId, ...accountIds]
  )
  return new Map(rows.map((r) => [r.account_id, rowToResult(r)]))
}

export async function getAccountScanResults(instanceId: string): Promise<AccountScanResult[]> {
  const rows = await dbClient.all<RawRow>(
    'SELECT * FROM account_scan_results WHERE instance_id = ? ORDER BY scanned_at DESC', [instanceId]
  )
  return rows.map(rowToResult)
}

// Review Log rows still awaiting approve/reject (always 0 under open registration).
export async function countPendingReviewLogResults(instanceId: string): Promise<number> {
  const row = await dbClient.get<{ c: number }>(
    "SELECT COUNT(*) as c FROM account_scan_results WHERE instance_id = ? AND predicted_action = 'none' AND acc_approved = 0",
    [instanceId]
  )
  return row?.c ?? 0
}
