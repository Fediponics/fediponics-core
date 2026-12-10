import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Flags deliveries that arrived on the pre-UUID numeric webhook URL.
export const migration: IMigration = {
  version: 41,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE webhook_deliveries ADD COLUMN via_legacy_id INTEGER NOT NULL DEFAULT 0;`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE webhook_deliveries DROP COLUMN via_legacy_id;`)
  },
}
