import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// A rule that doesn't report is now "review only": its matches wait under
// Review. The stored mode follows ('dry_run' becomes 'review'), and so does
// the column DEFAULT, which SQLite can only change by rebuilding the table.
function rebuild(db: Database.Database, from: string, to: string): void {
  db.exec(`
    CREATE TABLE timeline_scan_rules_new (
      id TEXT PRIMARY KEY,
      instance_id TEXT NOT NULL,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      mode TEXT NOT NULL DEFAULT '${to}',
      groups TEXT NOT NULL,
      report_comment TEXT NOT NULL,
      forward INTEGER NOT NULL DEFAULT 0,
      posts_checked INTEGER NOT NULL DEFAULT 0,
      posts_matched INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    INSERT INTO timeline_scan_rules_new SELECT
      id, instance_id, name, enabled, CASE WHEN mode = '${from}' THEN '${to}' ELSE mode END, groups, report_comment, forward,
      posts_checked, posts_matched, created_by, created_at, updated_at
    FROM timeline_scan_rules ORDER BY rowid;
    DROP TABLE timeline_scan_rules;
    ALTER TABLE timeline_scan_rules_new RENAME TO timeline_scan_rules;
    CREATE INDEX idx_timeline_scan_rules_instance ON timeline_scan_rules (instance_id);
  `)
}

export const migration: IMigration = {
  version: 30,
  up(db: Database.Database) { rebuild(db, 'dry_run', 'review') },
  down(db: Database.Database) { rebuild(db, 'review', 'dry_run') },
}
