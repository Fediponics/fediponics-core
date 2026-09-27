import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Backoff for staff re-checks that fail (see staff-reverify.ts): consecutive
// failures, and the earliest next attempt (NULL: any time).
export const migration: IMigration = {
  version: 11,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE tokens ADD COLUMN staff_check_failures INTEGER NOT NULL DEFAULT 0`)
    db.exec(`ALTER TABLE tokens ADD COLUMN staff_check_next_at INTEGER`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE tokens DROP COLUMN staff_check_next_at`)
    db.exec(`ALTER TABLE tokens DROP COLUMN staff_check_failures`)
  },
}
