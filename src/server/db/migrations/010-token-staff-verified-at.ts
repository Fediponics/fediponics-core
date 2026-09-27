import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// When the holder's staff role was last confirmed (sign-in or staff-reverify.ts).
// NULL: due on the first re-check after deploy.
export const migration: IMigration = {
  version: 10,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE tokens ADD COLUMN staff_verified_at INTEGER`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE tokens DROP COLUMN staff_verified_at`)
  },
}
