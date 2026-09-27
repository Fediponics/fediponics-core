import crypto from 'crypto'
import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// sessions.id used to hold the raw cookie value, so anyone who could read
// the database (a backup, a leaked copy) held working sessions for every
// signed-in user. It now holds SHA-256(cookie value) — see hashSessionId in
// db/sessions.ts. Existing rows are rehashed in place so nobody is signed
// out by the deploy. Inlined rather than importing hashSessionId so this
// migration keeps doing exactly what it did if that helper ever changes.
export const migration: IMigration = {
  version: 9,
  up(db: Database.Database) {
    const rows = db.prepare('SELECT id FROM sessions').all() as { id: string }[]
    const update = db.prepare('UPDATE sessions SET id = ? WHERE id = ?')
    for (const { id } of rows) {
      update.run(crypto.createHash('sha256').update(id).digest('hex'), id)
    }
  },
  // A hash can't be reversed into the cookie value, so the only way back is
  // to drop every session — everyone signs in again.
  down(db: Database.Database) {
    db.exec('DELETE FROM sessions')
  },
}
