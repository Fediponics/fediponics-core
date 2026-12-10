import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

const columns = (db: Database.Database) =>
  db.prepare("SELECT name FROM pragma_table_info('bot_scanner_config')").pluck().all() as string[]

describe('migration 034: drop unused scanner columns', () => {
  it('folds run stats missing from the daily totals in, keeping existing days, then drops the table', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 33 })
    db.exec("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://a.example', 'c', 's')")
    db.exec("INSERT INTO scanner_daily_stats (instance_id, date, runs, accounts_checked) VALUES ('i', '2026-05-01', 9, 90)")
    const run = db.prepare("INSERT INTO scanner_run_stats (instance_id, run_at, accounts_checked, accounts_suspended) VALUES ('i', unixepoch(?), ?, ?)")
    run.run('2026-05-01 10:00', 5, 1)
    run.run('2026-05-02 10:00', 4, 1)
    run.run('2026-05-02 11:00', 6, 0)
    db.exec("INSERT INTO bot_scanner_config (instance_id, no_avatar_score, trigger_mode) VALUES ('i', 10, 'webhook')")
    migrate(db, migrations, { targetVersion: 34 })

    expect(db.prepare('SELECT date, runs, accounts_checked, accounts_suspended FROM scanner_daily_stats ORDER BY date').all()).toEqual([
      { date: '2026-05-01', runs: 9, accounts_checked: 90, accounts_suspended: 0 },
      { date: '2026-05-02', runs: 2, accounts_checked: 10, accounts_suspended: 1 },
    ])
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'scanner_run_stats'").get()).toBeUndefined()
    expect(columns(db)).not.toContain('no_avatar_score')
    expect(columns(db)).not.toContain('trigger_mode')
    expect(columns(db)).toContain('suspicious_tlds_custom')
  })

  it('keeps the rows, keys and defaults of the columns it keeps', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 33 })
    db.exec("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://a.example', 'c', 's')")
    db.exec("INSERT INTO bot_scanner_config (instance_id, suspend_threshold, timezone, signal_baseline) VALUES ('i', 90, 'UTC', 'b')")
    const before = columns(db)
    migrate(db, migrations, { targetVersion: 34 })

    const after = columns(db)
    expect(after).toHaveLength(before.length - 53)
    expect(after).toEqual(before.filter((c) => after.includes(c)))
    expect(db.prepare('SELECT instance_id, suspend_threshold, timezone, signal_baseline, public_scanner_profile, scanner_needs_admin_write FROM bot_scanner_config').get())
      .toEqual({ instance_id: 'i', suspend_threshold: 90, timezone: 'UTC', signal_baseline: 'b', public_scanner_profile: 0, scanner_needs_admin_write: 1 })
    expect(db.prepare("SELECT \"table\", \"from\" FROM pragma_foreign_key_list('bot_scanner_config') ORDER BY \"from\"").all())
      .toEqual([{ table: 'instances', from: 'instance_id' }, { table: 'tokens', from: 'preferred_token_id' }])
    expect(db.prepare("SELECT pk FROM pragma_table_info('bot_scanner_config') WHERE name = 'instance_id'").pluck().get()).toBe(1)
    expect(() => db.exec("INSERT INTO bot_scanner_config (instance_id) VALUES ('i')")).toThrow(/UNIQUE/)
  })

  it('clears a dangling token reference and drops a config whose instance is gone, rather than failing', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 33 })
    db.exec("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://a.example', 'c', 's')")
    db.pragma('foreign_keys = OFF')
    db.exec("INSERT INTO bot_scanner_config (instance_id, preferred_token_id, suspend_threshold) VALUES ('i', 'gone', 90)")
    db.exec("INSERT INTO bot_scanner_config (instance_id) VALUES ('deleted')")
    db.pragma('foreign_keys = ON')
    migrate(db, migrations, { targetVersion: 34 })

    expect(db.prepare('SELECT instance_id, preferred_token_id, suspend_threshold FROM bot_scanner_config').all())
      .toEqual([{ instance_id: 'i', preferred_token_id: null, suspend_threshold: 90 }])
    expect(db.prepare('SELECT * FROM pragma_foreign_key_check').all()).toEqual([])
  })

  it('brings the table and columns back on the way down', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 34 })
    const after = columns(db)
    migrate(db, migrations, { targetVersion: 33 })
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'scanner_run_stats'").get()).toBeDefined()
    expect(columns(db).length - after.length).toBe(53)
  })
})
