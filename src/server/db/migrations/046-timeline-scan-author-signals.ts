import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Shared bot signals for post authors: the ones a matching rule used, kept with
// a match while its text is (JSON), and daily counts of lookups.
export const migration: IMigration = {
  version: 46,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE timeline_scan_posts ADD COLUMN author_signals TEXT;
      ALTER TABLE timeline_scan_daily_stats ADD COLUMN author_lookups INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE timeline_scan_daily_stats ADD COLUMN author_lookup_failures INTEGER NOT NULL DEFAULT 0;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE timeline_scan_posts DROP COLUMN author_signals;
      ALTER TABLE timeline_scan_daily_stats DROP COLUMN author_lookups;
      ALTER TABLE timeline_scan_daily_stats DROP COLUMN author_lookup_failures;
    `)
  },
}
