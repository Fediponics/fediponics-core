import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Auto-reject for accounts awaiting approval. NULL settings read as the code
// defaults, like the other thresholds; a NULL reject_enabled also marks it as
// never saved, so activation can turn it on for approval-mode instances.
export const migration: IMigration = {
  version: 39,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE bot_scanner_config ADD COLUMN reject_enabled INTEGER;
      ALTER TABLE bot_scanner_config ADD COLUMN reject_threshold INTEGER;
      ALTER TABLE scanner_daily_stats ADD COLUMN accounts_rejected INTEGER NOT NULL DEFAULT 0;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE scanner_daily_stats DROP COLUMN accounts_rejected;
      ALTER TABLE bot_scanner_config DROP COLUMN reject_threshold;
      ALTER TABLE bot_scanner_config DROP COLUMN reject_enabled;
    `)
  },
}
