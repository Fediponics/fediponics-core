import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

export const migration: IMigration = {
  version: 2,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE bot_scanner_config ADD COLUMN language_check_score INTEGER`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE bot_scanner_config DROP COLUMN language_check_score`)
  },
}
