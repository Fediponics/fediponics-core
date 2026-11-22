import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// New instances scan remote and local posts ('all'), not just remote. SQLite
// can't change a column DEFAULT in place, so the table is rebuilt; existing
// rows keep the scope they have.
function rebuild(db: Database.Database, scopeDefault: string): void {
  db.exec(`
    CREATE TABLE timeline_scan_config_new (
      instance_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      enabled_by TEXT,
      enabled_at INTEGER,
      preferred_token_id TEXT,
      account_username TEXT,
      ephemeral_token_mode INTEGER NOT NULL DEFAULT 0,
      stream_status TEXT,
      stream_error TEXT,
      stream_updated_at INTEGER,
      posts_seen INTEGER NOT NULL DEFAULT 0,
      posts_seen_since INTEGER,
      scope TEXT NOT NULL DEFAULT '${scopeDefault}'
    );
    INSERT INTO timeline_scan_config_new SELECT
      instance_id, enabled, enabled_by, enabled_at, preferred_token_id, account_username, ephemeral_token_mode,
      stream_status, stream_error, stream_updated_at, posts_seen, posts_seen_since, scope
    FROM timeline_scan_config;
    DROP TABLE timeline_scan_config;
    ALTER TABLE timeline_scan_config_new RENAME TO timeline_scan_config;
  `)
}

export const migration: IMigration = {
  version: 28,
  up(db: Database.Database) { rebuild(db, 'all') },
  down(db: Database.Database) { rebuild(db, 'remote') },
}
