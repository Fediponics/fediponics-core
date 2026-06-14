import { migrate } from '@blackglory/better-sqlite3-migrations'
import db from './client.js'
import { migrations } from './migrations/index.js'

migrate(db, migrations, { throwOnNewerVersion: true })

// SQLite TEXT columns have no JSON shape enforcement, so a bug, manual edit,
// or schema change can leave a value that is syntactically valid text but the
// wrong JSON type (e.g. a bare string stored where an array is expected).
// Reading such a value would crash or silently corrupt state. This list drives
// a startup sweep that NULLs out any wrongly-shaped values so they recover to
// their UI defaults on the next read.
export const SCANNER_JSON_SHAPE_SWEEPS: ReadonlyArray<readonly [column: string, expected: 'string[]' | 'object[]' | 'object']> = [
  ['suspicious_tlds_custom', 'string[]'],
  ['common_tlds_custom', 'string[]'],
  ['payment_domains_custom', 'string[]'],
  ['commercial_domains_custom', 'string[]'],
  ['not_common_provider_custom', 'string[]'],
  ['last_run_service_errors', 'string[]'],
  ['commercial_keyword_lists', 'object[]'],
  ['custom_keyword_groups', 'object[]'],
  ['ipqs_email_fraud_bands', 'object[]'],
  ['ipqs_ip_fraud_bands', 'object[]'],
  ['ipqs_ip_country_entries', 'object[]'],
  ['username_signals', 'object'],
  ['email_signals', 'object'],
  ['account_signals', 'object'],
  ['activity_signals', 'object'],
  ['post_signals', 'object'],
  ['ip_signals', 'object'],
]

export function sweepCorruptScannerJson(): void {
  for (const [column, expected] of SCANNER_JSON_SHAPE_SWEEPS) {
    if (expected === 'object') {
      db.exec(`
        UPDATE bot_scanner_config SET ${column} = NULL
        WHERE ${column} IS NOT NULL
          AND CASE
            WHEN json_valid(${column}) = 0 THEN 1
            WHEN json_type(${column}) != 'object' THEN 1
            ELSE 0
          END = 1
      `)
    } else {
      const elementType = expected === 'string[]' ? 'text' : 'object'
      db.exec(`
        UPDATE bot_scanner_config SET ${column} = NULL
        WHERE ${column} IS NOT NULL
          AND CASE
            WHEN json_valid(${column}) = 0 THEN 1
            WHEN json_type(${column}) != 'array' THEN 1
            WHEN EXISTS (SELECT 1 FROM json_each(${column}) WHERE json_each.type != '${elementType}') THEN 1
            ELSE 0
          END = 1
      `)
    }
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
  'welcome_post_min_interaction_seconds',
  'welcome_post_too_fast_reply_score', 'welcome_post_too_fast_fav_score', 'welcome_post_too_fast_boost_score',
]

export function sweepCorruptScannerIntegers(): void {
  for (const column of SCANNER_INTEGER_COLUMN_SWEEPS) {
    db.exec(`
      UPDATE bot_scanner_config SET ${column} = NULL
      WHERE ${column} IS NOT NULL AND typeof(${column}) != 'integer'
    `)
  }
}

sweepCorruptScannerIntegers()

// Null out any timezone values that aren't valid IANA identifiers. SQLite
// can't validate this, so we do it in JS via Intl. NULL recovers to the UI
// default on next read.
;(function sweepInvalidTimezones() {
  const rows = db.prepare(
    `SELECT DISTINCT instance_id, timezone FROM bot_scanner_config WHERE timezone IS NOT NULL`
  ).all() as { instance_id: number; timezone: string }[]
  const invalid = rows.filter(r => {
    try { Intl.DateTimeFormat(undefined, { timeZone: r.timezone }); return false }
    catch { return true }
  })
  if (invalid.length === 0) return
  const stmt = db.prepare(`UPDATE bot_scanner_config SET timezone = NULL WHERE instance_id = ?`)
  for (const r of invalid) stmt.run(r.instance_id)
})()
