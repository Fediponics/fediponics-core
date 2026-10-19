import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'
import { LEGACY_SIGNAL_BASELINE } from '../../../shared/legacy-signal-baseline.js'

// Stored signals now read over a per-instance baseline (the defaults the
// instance started with), and a signal missing from both reads as off. Every
// existing instance followed the legacy defaults, so they become its baseline.
export const migration: IMigration = {
  version: 23,
  up(db: Database.Database) {
    db.exec('ALTER TABLE bot_scanner_config ADD COLUMN signal_baseline TEXT')
    db.prepare(`INSERT INTO bot_scanner_config (instance_id)
      SELECT id FROM instances WHERE id NOT IN (SELECT instance_id FROM bot_scanner_config)`).run()
    db.prepare('UPDATE bot_scanner_config SET signal_baseline = ?').run(JSON.stringify(LEGACY_SIGNAL_BASELINE))
  },
  down(db: Database.Database) {
    db.exec('ALTER TABLE bot_scanner_config DROP COLUMN signal_baseline')
  },
}
