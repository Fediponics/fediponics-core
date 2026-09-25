import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// A session is issued to any Mastodon staff member — administrator AND
// moderator alike — because both need the scanner. Some actions want the
// narrower group, and until now nothing recorded which one you are:
// `tokens.role` holds the role's *name*, which instances can rename or
// invent freely, so it is no safer to match on than a product's display
// name. The permission bitmask from /verify_credentials is the stable fact,
// but it was only read at login to check "is this account staff at all" and
// then discarded.
//
// NULL, not 0, is the default: it means "this session pre-dates the column",
// which is distinct from "we checked and they are not an administrator".
// Callers must treat NULL as unknown and fall back to their previous
// behaviour, or every already-signed-in user would be demoted on deploy.
// Sessions age out within SESSION_MAX_AGE_SECONDS, so the unknowns drain on
// their own.
export const migration: IMigration = {
  version: 7,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE tokens ADD COLUMN is_instance_admin INTEGER`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE tokens DROP COLUMN is_instance_admin`)
  },
}
