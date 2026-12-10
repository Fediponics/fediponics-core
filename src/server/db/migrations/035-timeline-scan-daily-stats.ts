import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Timeline scan totals per instance per UTC day, counts only, for the operator's
// usage and health views, kept 400 days. The heartbeat lets a stream whose
// worker stopped read as stale; the rate is posts a minute over the last few minutes.
// The two post indexes keep the polled health view's counts off a full table pass.
export const migration: IMigration = {
  version: 35,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE timeline_scan_daily_stats (
        instance_id TEXT NOT NULL REFERENCES instances(id),
        date TEXT NOT NULL,
        posts_seen INTEGER NOT NULL DEFAULT 0,
        posts_matched INTEGER NOT NULL DEFAULT 0,
        reports_auto INTEGER NOT NULL DEFAULT 0,
        reports_manual INTEGER NOT NULL DEFAULT 0,
        dismissed INTEGER NOT NULL DEFAULT 0,
        report_limit_hits INTEGER NOT NULL DEFAULT 0,
        connected_seconds INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (instance_id, date)
      );
      CREATE INDEX idx_timeline_scan_daily_stats_date ON timeline_scan_daily_stats (date);
      CREATE INDEX idx_timeline_scan_posts_unreported ON timeline_scan_posts (instance_id, state) WHERE state != 'reported';
      CREATE INDEX idx_timeline_scan_posts_reported_at
        ON timeline_scan_posts (reported_at, account_acct, report_rule_id, instance_id) WHERE state = 'reported';
      ALTER TABLE timeline_scan_config ADD COLUMN stream_heartbeat_at INTEGER;
      ALTER TABLE timeline_scan_config ADD COLUMN stream_posts_per_minute REAL;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE timeline_scan_config DROP COLUMN stream_posts_per_minute;
      ALTER TABLE timeline_scan_config DROP COLUMN stream_heartbeat_at;
      DROP INDEX idx_timeline_scan_posts_reported_at;
      DROP INDEX idx_timeline_scan_posts_unreported;
      DROP TABLE timeline_scan_daily_stats;
    `)
  },
}
