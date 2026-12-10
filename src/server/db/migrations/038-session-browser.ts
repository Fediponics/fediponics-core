import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Which browser each session belongs to (a random id). Existing sessions are
// grouped per person, so signing out of one ends them all, as before.
export const migration: IMigration = {
  version: 38,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN browser_id TEXT NOT NULL DEFAULT '';
      UPDATE sessions SET browser_id = 'legacy:' || COALESCE(
        (SELECT t.app_user_id FROM tokens t WHERE t.id = sessions.token_id), 'token:' || token_id);
      CREATE INDEX idx_sessions_browser_id ON sessions(browser_id);
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      DROP INDEX idx_sessions_browser_id;
      ALTER TABLE sessions DROP COLUMN browser_id;
    `)
  },
}
