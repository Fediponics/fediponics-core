import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Monthly counts of actioned accounts per signal, kept when the action
// records they were counted from are deleted (see rollUpAndDeleteScannerActions).
export const migration: IMigration = {
  version: 21,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE scanner_action_monthly_totals (
        instance_id TEXT NOT NULL REFERENCES instances(id),
        month TEXT NOT NULL,
        reason TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (instance_id, month, reason)
      );
    `)
  },
  down(db: Database.Database) {
    db.exec('DROP TABLE IF EXISTS scanner_action_monthly_totals;')
  },
}
