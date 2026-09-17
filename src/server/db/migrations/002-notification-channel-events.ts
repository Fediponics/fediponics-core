import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Per-channel event-type subscription. Existing channels default to
// 'scanner_action' only, preserving today's behavior (they don't suddenly
// start getting new-account notifications they never asked for).
export const migration: IMigration = {
  version: 2,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE notification_channels ADD COLUMN events TEXT NOT NULL DEFAULT '["scanner_action"]';
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE notification_channels DROP COLUMN events;
    `)
  },
}
