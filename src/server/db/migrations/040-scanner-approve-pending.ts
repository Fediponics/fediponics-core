import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Auto-approve for low-scoring accounts awaiting approval. NULL settings read
// as the code defaults (off, threshold 10).
export const migration: IMigration = {
  version: 40,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE bot_scanner_config ADD COLUMN approve_enabled INTEGER;
      ALTER TABLE bot_scanner_config ADD COLUMN approve_threshold INTEGER;
      ALTER TABLE scanner_daily_stats ADD COLUMN accounts_approved INTEGER NOT NULL DEFAULT 0;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE scanner_daily_stats DROP COLUMN accounts_approved;
      ALTER TABLE bot_scanner_config DROP COLUMN approve_threshold;
      ALTER TABLE bot_scanner_config DROP COLUMN approve_enabled;
    `)
  },
}
