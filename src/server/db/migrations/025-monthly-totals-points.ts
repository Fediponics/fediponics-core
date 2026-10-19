import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Summed signal scores alongside the counts, so the breakdown can rank by
// points. Months rolled up before this read as 0 points.
export const migration: IMigration = {
  version: 25,
  up(db: Database.Database) {
    db.exec('ALTER TABLE scanner_action_monthly_totals ADD COLUMN points REAL NOT NULL DEFAULT 0;')
  },
  down(db: Database.Database) {
    db.exec('ALTER TABLE scanner_action_monthly_totals DROP COLUMN points;')
  },
}
