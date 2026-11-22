import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// An instance administrator can raise timeline scan's hourly report limit for
// a while, during a spam wave: the raised limit, when it ends, and who raised it.
export const migration: IMigration = {
  version: 29,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE timeline_scan_config ADD COLUMN report_limit INTEGER;
      ALTER TABLE timeline_scan_config ADD COLUMN report_limit_until INTEGER;
      ALTER TABLE timeline_scan_config ADD COLUMN report_limit_by TEXT;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE timeline_scan_config DROP COLUMN report_limit_by;
      ALTER TABLE timeline_scan_config DROP COLUMN report_limit_until;
      ALTER TABLE timeline_scan_config DROP COLUMN report_limit;
    `)
  },
}
