import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Reusable warning texts for account actions. Mastodon has its own presets
// but no API to read them, so each instance keeps a copy here.
export const migration: IMigration = {
  version: 26,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE account_warning_presets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id TEXT NOT NULL REFERENCES instances(id),
        title TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
      CREATE INDEX idx_account_warning_presets_instance ON account_warning_presets(instance_id);
    `)
  },
  down(db: Database.Database) {
    db.exec('DROP TABLE IF EXISTS account_warning_presets;')
  },
}
