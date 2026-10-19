import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// The scanner feedback feature was removed; its rows go with it.
export const migration: IMigration = {
  version: 18,
  up(db: Database.Database) {
    db.exec('DROP TABLE IF EXISTS scanner_feedback')
  },
  down(db: Database.Database) {
    db.exec(`
      CREATE TABLE scanner_feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id TEXT NOT NULL REFERENCES instances(id),
        entry_json TEXT NOT NULL,
        note TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
      CREATE INDEX idx_scanner_feedback_instance ON scanner_feedback(instance_id);
    `)
  },
}
