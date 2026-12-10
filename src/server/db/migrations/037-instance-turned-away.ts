import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// When staff of an instance were last turned away (no invite, or signups
// closed), and why. Kept apart from last_sign_in_failure so a later failure,
// which anyone can cause, can't erase it.
export const migration: IMigration = {
  version: 37,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE instances ADD COLUMN turned_away_at INTEGER;
      ALTER TABLE instances ADD COLUMN turned_away_reason TEXT;
      UPDATE instances SET turned_away_at = last_sign_in_failure_at, turned_away_reason = last_sign_in_failure
        WHERE last_sign_in_failure IN ('invite_required', 'signup_closed');
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE instances DROP COLUMN turned_away_at;
      ALTER TABLE instances DROP COLUMN turned_away_reason;
    `)
  },
}
