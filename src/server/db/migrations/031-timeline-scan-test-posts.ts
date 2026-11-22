import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Test runs no longer store their matches, and the page no longer shows or
// clears stored ones. Reported test matches join the live ones, as a report
// from a test run is now stored; the rest are deleted. A reported test match
// whose post the stream also stored stays as it is, for the 24-hour check.
export const migration: IMigration = {
  version: 31,
  up(db: Database.Database) {
    db.exec(`
      UPDATE OR IGNORE timeline_scan_posts SET source = 'stream' WHERE source = 'test' AND state = 'reported';
      DELETE FROM timeline_scan_post_rules
        WHERE post_id IN (SELECT id FROM timeline_scan_posts WHERE source = 'test' AND state != 'reported');
      DELETE FROM timeline_scan_posts WHERE source = 'test' AND state != 'reported';
    `)
  },
  // The deleted matches can't come back.
  down() {},
}
