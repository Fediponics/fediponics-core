import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

export const migration: IMigration = {
  version: 3,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE account_scan_results ADD COLUMN scan_ip_country TEXT`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE account_scan_results DROP COLUMN scan_ip_country`)
  },
}
