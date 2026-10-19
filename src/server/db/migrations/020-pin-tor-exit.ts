import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// The Tor exit node check becomes off by default. Scanner configs that
// relied on the old default (no stored torExit check) get it written out,
// so existing instances keep the lookup they had.
const OLD_DEFAULT = { enabled: true, score: 35 }

export const migration: IMigration = {
  version: 20,
  up(db: Database.Database) {
    const rows = db.prepare('SELECT instance_id, ip_signals FROM bot_scanner_config').all() as { instance_id: string; ip_signals: string | null }[]
    const update = db.prepare('UPDATE bot_scanner_config SET ip_signals = ? WHERE instance_id = ?')
    for (const row of rows) {
      let stored: Record<string, unknown> = {}
      try {
        const parsed: unknown = row.ip_signals ? JSON.parse(row.ip_signals) : null
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed as Record<string, unknown>
      } catch {
        // Unreadable JSON already reads as "all defaults".
      }
      if ('torExit' in stored) continue
      update.run(JSON.stringify({ ...stored, torExit: OLD_DEFAULT }), row.instance_id)
    }
  },
  // The pinned value equals the old default, so there is nothing to undo.
  down() {},
}
