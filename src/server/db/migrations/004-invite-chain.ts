import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

export const migration: IMigration = {
  version: 4,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE bot_scanner_config ADD COLUMN invite_chain_enabled INTEGER;
      ALTER TABLE bot_scanner_config ADD COLUMN invite_chain_score INTEGER;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE bot_scanner_config DROP COLUMN invite_chain_enabled;
      ALTER TABLE bot_scanner_config DROP COLUMN invite_chain_score;
    `)
  },
}
