import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Each signal's old on/off and points columns, copied into the *_signals JSON
// columns when those replaced them, plus the old self-registered webhook mode.
const SIGNAL_CHECKS = [
  'suspicious_tlds', 'common_tlds', 'subdomain', 'night_signup', 'language_check', 'no_avatar', 'empty_bio',
  'no_header', 'no_posts', 'payment_domains', 'commercial_domains', 'invite_chain',
  'ipqs_email_honeypot', 'ipqs_email_spam_trap', 'ipqs_email_disposable', 'ipqs_email_recent_abuse', 'ipqs_email_leaked',
  'ipqs_ip_bot', 'ipqs_ip_proxy', 'ipqs_ip_vpn', 'ipqs_ip_recent_abuse',
]
const COLUMNS: ReadonlyArray<readonly [name: string, type: string]> = [
  ...SIGNAL_CHECKS.flatMap((check) => [[`${check}_enabled`, 'INTEGER'], [`${check}_score`, 'INTEGER']] as const),
  ['ipqs_email_fraud_enabled', 'INTEGER'], ['ipqs_email_fraud_bands', 'TEXT'],
  ['ipqs_ip_fraud_enabled', 'INTEGER'], ['ipqs_ip_fraud_bands', 'TEXT'],
  ['ipqs_ip_country_enabled', 'INTEGER'], ['ipqs_ip_country_entries', 'TEXT'],
  ['unconfirmed_email_enabled', 'INTEGER'], ['unconfirmed_email_bands', 'TEXT'],
  ['homoglyph_matching_enabled', 'INTEGER'],
  ['trigger_mode', "TEXT NOT NULL DEFAULT 'interval'"], ['webhook_id', 'TEXT'],
]

// Drops scanner_run_stats, unwritten since scanner_daily_stats replaced it,
// and bot_scanner_config columns nothing reads.
export const migration: IMigration = {
  version: 34,
  up(db: Database.Database) {
    // The backfill that ran when the daily table replaced it, so no run is lost.
    // UTC on purpose: these runs predate timezone dating, so their days are UTC days.
    db.exec(`
      INSERT OR IGNORE INTO scanner_daily_stats
        (instance_id, date, runs, accounts_checked, accounts_actioned, accounts_silenced, accounts_frozen,
         accounts_suspended, ipqs_api_calls, ipqs_cache_hits)
      SELECT instance_id, strftime('%Y-%m-%d', run_at, 'unixepoch'), COUNT(*),
        TOTAL(accounts_checked), TOTAL(accounts_actioned), TOTAL(accounts_silenced), TOTAL(accounts_frozen),
        TOTAL(accounts_suspended), TOTAL(ipqs_api_calls), TOTAL(ipqs_cache_hits)
      FROM scanner_run_stats
      WHERE instance_id IN (SELECT id FROM instances)
      GROUP BY instance_id, strftime('%Y-%m-%d', run_at, 'unixepoch');
      DROP TABLE scanner_run_stats;
    `)
    for (const [name] of COLUMNS) db.exec(`ALTER TABLE bot_scanner_config DROP COLUMN ${name}`)
  },
  // The table and columns come back empty.
  down(db: Database.Database) {
    for (const [name, type] of COLUMNS) db.exec(`ALTER TABLE bot_scanner_config ADD COLUMN ${name} ${type}`)
    db.exec(`
      CREATE TABLE scanner_run_stats (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id TEXT NOT NULL REFERENCES instances(id),
        run_at INTEGER NOT NULL DEFAULT (unixepoch()),
        accounts_checked INTEGER NOT NULL DEFAULT 0,
        accounts_actioned INTEGER NOT NULL DEFAULT 0,
        accounts_silenced INTEGER NOT NULL DEFAULT 0,
        accounts_frozen INTEGER NOT NULL DEFAULT 0,
        accounts_suspended INTEGER NOT NULL DEFAULT 0,
        ipqs_api_calls INTEGER NOT NULL DEFAULT 0,
        ipqs_cache_hits INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_scanner_run_stats_instance ON scanner_run_stats(instance_id);
    `)
  },
}
