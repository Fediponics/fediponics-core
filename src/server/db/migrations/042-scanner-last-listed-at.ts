import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// When the last real scan took its account listing (last_run_at is when it finished).
export const migration: IMigration = {
  version: 42,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE bot_scanner_config ADD COLUMN last_listed_at INTEGER;`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE bot_scanner_config DROP COLUMN last_listed_at;`)
  },
}
