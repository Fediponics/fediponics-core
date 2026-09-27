import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// When an instance first completed sign-in. NULL means /auth/login or
// /auth/link registered it but nobody has finished OAuth yet; those rows are
// swept once abandoned. Existing rows count as activated.
export const migration: IMigration = {
  version: 13,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE instances ADD COLUMN activated_at INTEGER`)
    db.exec(`UPDATE instances SET activated_at = created_at`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE instances DROP COLUMN activated_at`)
  },
}
