import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

const columns = (db: Database.Database, table: string) =>
  db.prepare(`SELECT name FROM pragma_table_info('${table}')`).pluck().all()

describe('migration 039: scanner reject pending', () => {
  it('adds the reject settings as unsaved and a zeroed rejected count', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 38 })
    db.prepare("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://a.example', 'c', 's')").run()
    db.prepare("INSERT INTO bot_scanner_config (instance_id, signal_baseline) VALUES ('i', '{}')").run()
    db.prepare("INSERT INTO scanner_daily_stats (instance_id, date, runs) VALUES ('i', '2026-12-01', 1)").run()
    migrate(db, migrations, { targetVersion: 39 })

    expect(db.prepare('SELECT reject_enabled, reject_threshold FROM bot_scanner_config').get())
      .toEqual({ reject_enabled: null, reject_threshold: null })
    expect(db.prepare('SELECT accounts_rejected FROM scanner_daily_stats').pluck().get()).toBe(0)
  })

  it('rolls back cleanly', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 39 })
    migrate(db, migrations, { targetVersion: 38 })
    expect(columns(db, 'bot_scanner_config')).not.toContain('reject_enabled')
    expect(columns(db, 'bot_scanner_config')).not.toContain('reject_threshold')
    expect(columns(db, 'scanner_daily_stats')).not.toContain('accounts_rejected')
  })
})
