import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

function setup() {
  const db = new Database(':memory:')
  migrate(db, migrations, { targetVersion: 43 })
  for (const id of ['handle', 'pinned', 'none', 'gone', 'downgraded']) {
    db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(id, `https://${id}.example`, 'c', 's')
  }
  const token = (id: string, instance: string, username: string, accessToken = '', staffVerifiedAt: number | null = 1) =>
    db.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, staff_verified_at) VALUES (?, ?, ?, 'Bearer', NULL, ?, ?)")
      .run(id, instance, accessToken, username, staffVerifiedAt)
  // Signed out (erased): the row a returning sign-in refills.
  token('handle-alice', 'handle', 'Alice')
  token('handle-bob', 'handle', 'bob', 'enc')
  token('pinned-carol', 'pinned', 'carol', 'enc')
  token('pinned-dave', 'pinned', 'dave')
  // Signed out by an app admin, which cleared their staff confirmation.
  token('gone-erin', 'gone', 'erin', '', null)
  // Gave up write access: the credential stays, its scope is cleared.
  token('downgraded-frank', 'downgraded', 'frank', 'enc')
  db.prepare('INSERT INTO bot_scanner_config (instance_id, preferred_token_id, scanner_user_handle) VALUES (?, ?, ?)').run('handle', null, 'alice')
  db.prepare('INSERT INTO bot_scanner_config (instance_id, preferred_token_id, scanner_user_handle) VALUES (?, ?, ?)').run('pinned', 'pinned-carol', 'dave')
  db.prepare('INSERT INTO bot_scanner_config (instance_id, preferred_token_id, scanner_user_handle) VALUES (?, ?, ?)').run('none', null, null)
  db.prepare('INSERT INTO bot_scanner_config (instance_id, preferred_token_id, scanner_user_handle) VALUES (?, ?, ?)').run('gone', null, 'erin')
  db.prepare('INSERT INTO bot_scanner_config (instance_id, preferred_token_id, scanner_user_handle) VALUES (?, ?, ?)').run('downgraded', null, 'frank')
  for (const [instance, pin, username] of [
    ['handle', null, 'alice'], ['pinned', 'pinned-carol', 'dave'], ['none', null, null], ['gone', null, 'erin'], ['downgraded', null, 'frank'],
  ]) {
    db.prepare('INSERT INTO timeline_scan_config (instance_id, preferred_token_id, account_username) VALUES (?, ?, ?)').run(instance, pin, username)
  }
  migrate(db, migrations, { targetVersion: 44 })
  return db
}

const pins = (db: Database.Database, table: string) =>
  Object.fromEntries((db.prepare(`SELECT instance_id, preferred_token_id FROM ${table}`).all() as { instance_id: string; preferred_token_id: string | null }[])
    .map((r) => [r.instance_id, r.preferred_token_id]))

const columns = (db: Database.Database, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)

describe('migration 044: pins outlive sign-out', () => {
  it.each(['bot_scanner_config', 'timeline_scan_config'])("re-pins %s's signed-out choice from its username, any case, keeping existing pins, but not someone removed (admin sign-out, downgrade)", (table) => {
    expect(pins(setup(), table)).toEqual({ handle: 'handle-alice', pinned: 'pinned-carol', none: null, gone: null, downgraded: null })
  })

  it('signs out someone blocked before blocking did, and clears every tool choice of them', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 43 })
    db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run('i', 'https://i.example', 'c', 's')
    db.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, display_name, staff_verified_at) VALUES ('mallory', 'i', 'enc', 'Bearer', 'read', 'mallory', 'M', 1)").run()
    db.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, staff_verified_at) VALUES ('ok', 'i', 'enc', 'Bearer', 'read', 'ok', 1)").run()
    db.prepare("INSERT INTO sessions (id, token_id, last_used_at) VALUES ('s', 'mallory', 1)").run()
    db.prepare("INSERT INTO blocked_app_users (id, username, instance_url) VALUES ('b', 'mallory', 'https://i.example')").run()
    db.prepare("INSERT INTO bot_scanner_config (instance_id, preferred_token_id, scanner_user_handle) VALUES ('i', 'mallory', 'mallory')").run()
    db.prepare("INSERT INTO onboarding_config (instance_id, preferred_token_id) VALUES ('i', 'mallory')").run()
    db.prepare("INSERT INTO timeline_scan_config (instance_id, preferred_token_id) VALUES ('i', 'ok')").run()
    migrate(db, migrations, { targetVersion: 44 })

    expect(pins(db, 'bot_scanner_config')).toEqual({ i: null })
    expect(pins(db, 'onboarding_config')).toEqual({ i: null })
    expect(pins(db, 'timeline_scan_config')).toEqual({ i: 'ok' })
    expect(db.prepare("SELECT access_token, display_name, staff_verified_at FROM tokens WHERE id = 'mallory'").get())
      .toEqual({ access_token: '', display_name: null, staff_verified_at: null })
    expect(db.prepare("SELECT 1 FROM sessions WHERE token_id = 'mallory'").get()).toBeUndefined()
    expect(db.prepare("SELECT access_token FROM tokens WHERE id = 'ok'").pluck().get()).toBe('enc')
  })

  it('drops the username columns', () => {
    const db = setup()
    expect(columns(db, 'bot_scanner_config')).not.toContain('scanner_user_handle')
    expect(columns(db, 'timeline_scan_config')).not.toContain('account_username')
  })
})
