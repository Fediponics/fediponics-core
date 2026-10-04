import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// The IFTAS denylist subscription feature was removed: drops its tables and
// its notification event kind. A channel that only had that kind is disabled
// rather than left to fall back to the default events.
const REMOVED_EVENT_KIND = 'iftas_sync_error'

export const migration: IMigration = {
  version: 15,
  up(db: Database.Database) {
    db.exec(`
      DROP TABLE IF EXISTS iftas_pending_retractions;
      DROP TABLE IF EXISTS iftas_instance_config;
      DROP TABLE IF EXISTS iftas_sync_error_state;
      DROP TABLE IF EXISTS iftas_domain_actions;
      DROP TABLE IF EXISTS iftas_subscriptions;
      DROP TABLE IF EXISTS iftas_list_refresh_log;
      DROP TABLE IF EXISTS iftas_list_entries;
    `)

    const channels = db
      .prepare('SELECT id, events FROM notification_channels WHERE events LIKE ?')
      .all(`%${REMOVED_EVENT_KIND}%`) as { id: number; events: string }[]
    for (const channel of channels) {
      let events: unknown
      try {
        events = JSON.parse(channel.events)
      } catch {
        continue
      }
      if (!Array.isArray(events)) continue
      const remaining = events.filter(kind => kind !== REMOVED_EVENT_KIND)
      if (remaining.length > 0) {
        db.prepare('UPDATE notification_channels SET events = ? WHERE id = ?').run(JSON.stringify(remaining), channel.id)
      } else {
        db.prepare(`UPDATE notification_channels SET events = '["scanner_action"]', enabled = 0 WHERE id = ?`).run(channel.id)
      }
    }
  },
  // Irreversible: the dropped data isn't restored.
  down() {},
}
