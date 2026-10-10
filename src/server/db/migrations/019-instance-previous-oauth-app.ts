import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// The OAuth app an instance was registered with before its last
// re-registration. Tokens issued to it can only be revoked with its
// credentials, so they are kept for that.
export const migration: IMigration = {
  version: 19,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE instances ADD COLUMN prev_client_id TEXT`)
    db.exec(`ALTER TABLE instances ADD COLUMN prev_client_secret TEXT`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE instances DROP COLUMN prev_client_secret`)
    db.exec(`ALTER TABLE instances DROP COLUMN prev_client_id`)
  },
}
