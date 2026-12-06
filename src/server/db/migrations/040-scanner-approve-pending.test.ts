import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

const columns = (db: Database.Database, table: string) =>
  db.prepare(`SELECT name FROM pragma_table_info('${table}')`).pluck().all()

describe('migration 040: scanner approve pending', () => {
  it('adds the approve settings as unsaved and a zeroed approved count', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 39 })
    db.prepare("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://a.example', 'c', 's')").run()
    db.prepare("INSERT INTO bot_scanner_config (instance_id, signal_baseline) VALUES ('i', '{}')").run()
    db.prepare("INSERT INTO scanner_daily_stats (instance_id, date, runs) VALUES ('i', '2026-12-01', 1)").run()
    migrate(db, migrations, { targetVersion: 40 })

    expect(db.prepare('SELECT approve_enabled, approve_threshold FROM bot_scanner_config').get())
      .toEqual({ approve_enabled: null, approve_threshold: null })
    expect(db.prepare('SELECT accounts_approved FROM scanner_daily_stats').pluck().get()).toBe(0)
  })

  it('rolls back cleanly', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 40 })
    migrate(db, migrations, { targetVersion: 39 })
    expect(columns(db, 'bot_scanner_config')).not.toContain('approve_enabled')
    expect(columns(db, 'bot_scanner_config')).not.toContain('approve_threshold')
    expect(columns(db, 'scanner_daily_stats')).not.toContain('accounts_approved')
  })
})
