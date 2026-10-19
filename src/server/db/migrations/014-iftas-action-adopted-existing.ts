import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Set when an action resolved as 'applied' by adopting a block that already
// existed (duplicate-block 422), so the activity log doesn't claim we made it.
export const migration: IMigration = {
  version: 14,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE iftas_domain_actions ADD COLUMN adopted_existing INTEGER NOT NULL DEFAULT 0`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE iftas_domain_actions DROP COLUMN adopted_existing`)
  },
}
