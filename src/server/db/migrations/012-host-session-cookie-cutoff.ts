import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Sessions created before this may still use the old `session` cookie (see session-cookie.ts).
export const migration: IMigration = {
  version: 12,
  up(db: Database.Database) {
    db.prepare('INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)')
      .run('legacy_session_cookie_cutoff', String(Math.floor(Date.now() / 1000)))
  },
  down(db: Database.Database) {
    db.prepare('DELETE FROM app_settings WHERE key = ?').run('legacy_session_cookie_cutoff')
  },
}
