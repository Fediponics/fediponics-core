import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

const columns = (db: Database.Database) =>
  (db.prepare('PRAGMA table_info(timeline_scan_config)').all() as { name: string }[]).map((c) => c.name)

describe('migration 045: timeline scan follows the instance Ephemeral mode', () => {
  it("drops timeline scan's own toggle and keeps its rows", () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 44 })
    db.prepare("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://i.example', 'c', 's')").run()
    db.prepare("INSERT INTO timeline_scan_config (instance_id, enabled, ephemeral_token_mode) VALUES ('i', 1, 1)").run()
    migrate(db, migrations, { targetVersion: 45 })

    expect(columns(db)).not.toContain('ephemeral_token_mode')
    expect(db.prepare("SELECT enabled FROM timeline_scan_config WHERE instance_id = 'i'").pluck().get()).toBe(1)
  })

  it('signs out the token its own toggle would have deleted, keeping the choice; not one someone is signed in with or another tool uses', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 44 })
    for (const id of ['gone', 'live', 'shared', 'off']) {
      db.prepare("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, 'c', 's')").run(id, `https://${id}.example`)
      db.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, display_name) VALUES (?, ?, 'enc', 'Bearer', 'read', 'mod', 'Mod')")
        .run(`${id}-tok`, id)
      db.prepare('INSERT INTO timeline_scan_config (instance_id, preferred_token_id, ephemeral_token_mode) VALUES (?, ?, ?)').run(id, `${id}-tok`, id === 'off' ? 0 : 1)
    }
    db.prepare("INSERT INTO sessions (id, token_id, last_used_at) VALUES ('s', 'live-tok', unixepoch())").run()
    db.prepare("INSERT INTO onboarding_config (instance_id, preferred_token_id) VALUES ('shared', 'shared-tok')").run()
    migrate(db, migrations, { targetVersion: 45 })

    const stored = (id: string) => db.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(id)
    expect(stored('gone-tok')).toBe('')
    expect(db.prepare("SELECT display_name FROM tokens WHERE id = 'gone-tok'").pluck().get()).toBeNull()
    expect(db.prepare("SELECT preferred_token_id FROM timeline_scan_config WHERE instance_id = 'gone'").pluck().get()).toBe('gone-tok')
    expect(stored('live-tok')).toBe('enc')
    expect(stored('shared-tok')).toBe('enc')
    expect(stored('off-tok')).toBe('enc')

    // Each instance that had the toggle on is told its choice changed; not one that hadn't.
    const notices = Object.fromEntries((db.prepare('SELECT instance_id, storage_notice FROM timeline_scan_config').all() as
      { instance_id: string; storage_notice: number }[]).map((r) => [r.instance_id, r.storage_notice]))
    expect(notices).toEqual({ gone: 1, live: 1, shared: 1, off: 0 })
  })

  it("rolls back to timeline scan's own toggle, on where the notice says it was", () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 44 })
    for (const [id, on] of [['on', 1], ['off', 0]] as const) {
      db.prepare("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, 'c', 's')").run(id, `https://${id}.example`)
      db.prepare('INSERT INTO timeline_scan_config (instance_id, ephemeral_token_mode) VALUES (?, ?)').run(id, on)
    }
    migrate(db, migrations, { targetVersion: 45 })
    migrate(db, migrations, { targetVersion: 44 })

    expect(columns(db)).toContain('ephemeral_token_mode')
    expect(columns(db)).not.toContain('storage_notice')
    expect(db.prepare('SELECT instance_id, ephemeral_token_mode FROM timeline_scan_config ORDER BY instance_id').all())
      .toEqual([{ instance_id: 'off', ephemeral_token_mode: 0 }, { instance_id: 'on', ephemeral_token_mode: 1 }])
  })

  it('no notice where the instance itself was already in Ephemeral mode', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 44 })
    db.prepare("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://i.example', 'c', 's')").run()
    db.prepare("INSERT INTO bot_scanner_config (instance_id, ephemeral_token_mode) VALUES ('i', 1)").run()
    db.prepare("INSERT INTO timeline_scan_config (instance_id, ephemeral_token_mode) VALUES ('i', 1)").run()
    migrate(db, migrations, { targetVersion: 45 })
    expect(db.prepare("SELECT storage_notice FROM timeline_scan_config WHERE instance_id = 'i'").pluck().get()).toBe(0)

    // With no notice to go by, a rollback takes the toggle from the instance's own mode.
    migrate(db, migrations, { targetVersion: 44 })
    expect(db.prepare("SELECT ephemeral_token_mode FROM timeline_scan_config WHERE instance_id = 'i'").pluck().get()).toBe(1)
  })
})
