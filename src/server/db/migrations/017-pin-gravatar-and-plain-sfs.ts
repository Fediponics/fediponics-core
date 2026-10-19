import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Gravatar becomes off by default, and Stop Forum Spam lookups become hashed
// by default. Configs that relied on the old defaults get them written out,
// so existing instances keep the scoring they had.
const OLD_GRAVATAR = { enabled: true, score: 10 }

export const migration: IMigration = {
  version: 17,
  up(db: Database.Database) {
    const rows = db.prepare('SELECT instance_id, email_signals FROM bot_scanner_config').all() as { instance_id: string; email_signals: string | null }[]
    const update = db.prepare('UPDATE bot_scanner_config SET email_signals = ? WHERE instance_id = ?')
    for (const row of rows) {
      let stored: Record<string, unknown> = {}
      try {
        const parsed: unknown = row.email_signals ? JSON.parse(row.email_signals) : null
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed as Record<string, unknown>
      } catch {
        // Unreadable JSON already reads as "all defaults".
      }
      const next = { ...stored }
      let changed = false
      if (!('gravatar' in stored)) {
        next.gravatar = OLD_GRAVATAR
        changed = true
      }
      // Only where the lookup is on: a disabled one sends nothing either way,
      // and should pick up hashing if it's ever turned on.
      const sfs = stored.stopForumSpam
      if (sfs && typeof sfs === 'object' && !Array.isArray(sfs)
          && (sfs as Record<string, unknown>).enabled === true && !('hashEmail' in sfs)) {
        next.stopForumSpam = { ...sfs, hashEmail: false }
        changed = true
      }
      if (changed) update.run(JSON.stringify(next), row.instance_id)
    }
  },
  // The pinned values equal the old defaults, so there is nothing to undo.
  down() {},
}
