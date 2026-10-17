import { migrate } from '@blackglory/better-sqlite3-migrations'
import db from './client.js'
import { migrations } from './migrations/index.js'
import { remapLegacyMigrationVersion } from './migrations/legacy-version-remap.js'

// Runs on every boot; a no-op once a database has already been remapped
// (see legacy-version-remap.ts for why this exists).
remapLegacyMigrationVersion(db)

migrate(db, migrations, { throwOnNewerVersion: true })

// SQLite TEXT columns have no JSON shape enforcement, so a bug or schema
// change can leave syntactically valid text of the wrong JSON type (a
// bare string where an array is expected), crashing on read. This list
// drives a startup sweep that NULLs out wrongly-shaped values.
export const SCANNER_JSON_SHAPE_SWEEPS: ReadonlyArray<readonly [column: string, expected: 'string[]' | 'object[]' | 'object']> = [
  ['suspicious_tlds_custom', 'string[]'],
  ['common_tlds_custom', 'string[]'],
  ['payment_domains_custom', 'string[]'],
  ['commercial_domains_custom', 'string[]'],
  ['not_common_provider_custom', 'string[]'],
  ['disposable_custom', 'string[]'],
  ['known_vps_host_keywords_custom', 'string[]'],
  ['asn_blocklist_custom', 'string[]'],
  ['last_run_service_errors', 'string[]'],
  ['last_run_warnings', 'string[]'],
  ['commercial_keyword_lists', 'object[]'],
  ['custom_keyword_groups', 'object[]'],
  ['ipqs_email_fraud_bands', 'object[]'],
  ['ipqs_ip_fraud_bands', 'object[]'],
  ['ipqs_ip_country_entries', 'object[]'],
  ['unconfirmed_email_bands', 'object[]'],
  ['username_signals', 'object'],
  ['email_signals', 'object'],
  ['account_signals', 'object'],
  ['activity_signals', 'object'],
  ['post_signals', 'object'],
  ['ip_signals', 'object'],
  ['ipqs_email_signals', 'object'],
  ['ipqs_ip_signals', 'object'],
  ['misc_signals', 'object'],
  ['signal_baseline', 'object'],
]

// JSON.parse returns `undefined` only as our own "parse failed" sentinel
// below (valid JSON text never parses to the value `undefined`), so it
// doubles as the invalid-shape signal alongside a genuine shape mismatch.
function parseJsonSafely(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

function matchesJsonShape(value: unknown, expected: 'string[]' | 'object[]' | 'object'): boolean {
  const isPlainObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v)
  if (expected === 'object') return isPlainObject(value)
  if (!Array.isArray(value)) return false
  return expected === 'string[]'
    ? value.every((el) => typeof el === 'string')
    : value.every(isPlainObject)
}

export function sweepCorruptScannerJson(): void {
  for (const [column, expected] of SCANNER_JSON_SHAPE_SWEEPS) {
    const rows = db.prepare(
      `SELECT instance_id, ${column} as value FROM bot_scanner_config WHERE ${column} IS NOT NULL`
    ).all() as { instance_id: string; value: string }[]
    const invalidIds = rows
      .filter((r) => !matchesJsonShape(parseJsonSafely(r.value), expected))
      .map((r) => r.instance_id)
    if (invalidIds.length === 0) continue
    const stmt = db.prepare(`UPDATE bot_scanner_config SET ${column} = NULL WHERE instance_id = ?`)
    for (const id of invalidIds) stmt.run(id)
  }
}

sweepCorruptScannerJson()

export const SCANNER_INTEGER_COLUMN_SWEEPS: ReadonlyArray<string> = [
  'silence_threshold', 'freeze_threshold', 'suspend_threshold',
  'interval_minutes', 'max_account_age_days',
  'suspicious_tlds_score', 'common_tlds_score', 'subdomain_score',
  'night_signup_score', 'language_check_score', 'no_avatar_score', 'empty_bio_score',
  'no_header_score', 'no_posts_score', 'payment_domains_score',
  'commercial_domains_score', 'ipqs_email_honeypot_score', 'ipqs_email_spam_trap_score',
  'ipqs_email_disposable_score', 'ipqs_email_recent_abuse_score', 'ipqs_email_leaked_score',
  'ipqs_ip_bot_score', 'ipqs_ip_proxy_score', 'ipqs_ip_vpn_score', 'ipqs_ip_recent_abuse_score',
]

export function sweepCorruptScannerIntegers(): void {
  for (const column of SCANNER_INTEGER_COLUMN_SWEEPS) {
    const rows = db.prepare(
      `SELECT instance_id, ${column} as value FROM bot_scanner_config WHERE ${column} IS NOT NULL`
    ).all() as { instance_id: string; value: unknown }[]
    // A little more lenient than the old typeof(...) = 'integer' check: an
    // integer-valued REAL (5.0) now passes too, since better-sqlite3 already
    // collapses that SQLite storage-class distinction to a plain JS number —
    // the actual corruption this guards against (a string/blob/object landing
    // in a numeric column) is still caught below.
    const invalidIds = rows
      .filter((r) => typeof r.value !== 'number' || !Number.isInteger(r.value))
      .map((r) => r.instance_id)
    if (invalidIds.length === 0) continue
    const stmt = db.prepare(`UPDATE bot_scanner_config SET ${column} = NULL WHERE instance_id = ?`)
    for (const id of invalidIds) stmt.run(id)
  }
}

sweepCorruptScannerIntegers()

// Null out any timezone values that aren't valid IANA identifiers. SQLite
// can't validate this, so we do it in JS via Intl. NULL recovers to the UI
// default on next read.
;(function sweepInvalidTimezones() {
  const rows = db.prepare(
    `SELECT DISTINCT instance_id, timezone FROM bot_scanner_config WHERE timezone IS NOT NULL`
  ).all() as { instance_id: string; timezone: string }[]
  const invalid = rows.filter(r => {
    try { Intl.DateTimeFormat(undefined, { timeZone: r.timezone }); return false }
    catch { return true }
  })
  if (invalid.length === 0) return
  const stmt = db.prepare(`UPDATE bot_scanner_config SET timezone = NULL WHERE instance_id = ?`)
  for (const r of invalid) stmt.run(r.instance_id)
})()
