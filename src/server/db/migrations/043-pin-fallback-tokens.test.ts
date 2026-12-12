import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

function setup() {
  const db = new Database(':memory:')
  migrate(db, migrations, { targetVersion: 42 })
  const token = (id: string, instance: string, username: string, createdAt: number, accessToken = 'enc', scope: string | null = 'read') =>
    db.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, instance, accessToken, 'Bearer', scope, username, createdAt)
  for (const id of ['on', 'off', 'pinned', 'none']) {
    db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(id, `https://${id}.example`, 'c', 's')
  }
  token('on-old', 'on', 'alice', 1)
  token('on-new', 'on', 'bob', 2)
  token('on-erased', 'on', 'carol', 3, '')
  token('on-downgraded', 'on', 'dave', 4, 'enc', null)
  token('off-1', 'off', 'erin', 1)
  token('pinned-old', 'pinned', 'frank', 1)
  token('pinned-new', 'pinned', 'grace', 2)
  const config = (table: string, instance: string, enabled: number, pin: string | null) =>
    db.prepare(`INSERT INTO ${table} (instance_id, enabled, preferred_token_id) VALUES (?, ?, ?)`).run(instance, enabled, pin)
  for (const table of ['bot_scanner_config', 'onboarding_config']) {
    config(table, 'on', 1, null)
    config(table, 'off', 0, null)
    config(table, 'pinned', 1, 'pinned-old')
    config(table, 'none', 1, null)
  }
  migrate(db, migrations, { targetVersion: 43 })
  return db
}

const pins = (db: Database.Database, table: string) =>
  Object.fromEntries((db.prepare(`SELECT instance_id, preferred_token_id FROM ${table}`).all() as { instance_id: string; preferred_token_id: string | null }[])
    .map((r) => [r.instance_id, r.preferred_token_id]))

describe('migration 043: pin fallback tokens', () => {
  it.each(['bot_scanner_config', 'onboarding_config'])('pins each switched-on, unpinned %s to its newest usable token', (table) => {
    expect(pins(setup(), table)).toEqual({ on: 'on-new', off: null, pinned: 'pinned-old', none: null })
  })

  it("records the pinned account as the bot scanner's handle", () => {
    const db = setup()
    expect(db.prepare("SELECT scanner_user_handle FROM bot_scanner_config WHERE instance_id = 'on'").pluck().get()).toBe('bob')
  })
})
