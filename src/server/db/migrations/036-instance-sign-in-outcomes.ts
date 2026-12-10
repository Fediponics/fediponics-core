import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Why sign-ins to an instance stop short, for the operator's instance page:
// when one last started, and the last failure's reason code and time, with a
// running count. Holds no username, only the instance.
export const migration: IMigration = {
  version: 36,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE instances ADD COLUMN sign_in_started_at INTEGER;
      ALTER TABLE instances ADD COLUMN sign_in_failures INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE instances ADD COLUMN last_sign_in_failure TEXT;
      ALTER TABLE instances ADD COLUMN last_sign_in_failure_at INTEGER;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE instances DROP COLUMN sign_in_started_at;
      ALTER TABLE instances DROP COLUMN sign_in_failures;
      ALTER TABLE instances DROP COLUMN last_sign_in_failure;
      ALTER TABLE instances DROP COLUMN last_sign_in_failure_at;
    `)
  },
}
