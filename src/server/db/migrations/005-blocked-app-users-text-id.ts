import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'
import { newId } from '../ids.js'

// blocked_app_users.id was the last entity table still on INTEGER PRIMARY
// KEY AUTOINCREMENT (see DATABASE_PORTABILITY_PLAN.md step 3) — every other
// real entity table already uses app-level UUIDs via newId() so ids aren't
// enumerable when they surface in API responses. Nothing references this id
// as a foreign key, so this is a plain rebuild + reassign — no id-map table
// needed (contrast rebuildTableWithTextIds/buildIdMap, built for tables
// other rows still point at by the old integer id).
export const migration: IMigration = {
  version: 5,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE blocked_app_users_new (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        instance_url TEXT NOT NULL,
        display_name TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        UNIQUE(username, instance_url)
      );
    `)
    const rows = db.prepare('SELECT id, username, instance_url, display_name, created_at FROM blocked_app_users').all() as {
      id: number
      username: string
      instance_url: string
      display_name: string | null
      created_at: number
    }[]
    const insert = db.prepare(
      'INSERT INTO blocked_app_users_new (id, username, instance_url, display_name, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    for (const row of rows) {
      insert.run(newId(), row.username, row.instance_url, row.display_name, row.created_at)
    }
    db.exec(`
      DROP TABLE blocked_app_users;
      ALTER TABLE blocked_app_users_new RENAME TO blocked_app_users;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      CREATE TABLE blocked_app_users_old (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        instance_url TEXT NOT NULL,
        display_name TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        UNIQUE(username, instance_url)
      );
      INSERT INTO blocked_app_users_old (username, instance_url, display_name, created_at)
        SELECT username, instance_url, display_name, created_at FROM blocked_app_users;
      DROP TABLE blocked_app_users;
      ALTER TABLE blocked_app_users_old RENAME TO blocked_app_users;
    `)
  },
}
