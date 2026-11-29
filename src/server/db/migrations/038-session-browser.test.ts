import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

describe('migration 038: session browser', () => {
  it("groups each person's existing sessions as one browser", () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 37 })
    db.prepare("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://a.example', 'c', 's')").run()
    db.prepare("INSERT INTO app_users (id) VALUES ('u')").run()
    const token = db.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, app_user_id) VALUES (?, 'i', 'x', 'Bearer', 'read', ?)")
    token.run('a', 'u')
    token.run('b', 'u')
    token.run('solo', null)
    db.prepare("INSERT INTO sessions (id, token_id) VALUES ('s1', 'a'), ('s2', 'b'), ('s3', 'solo')").run()
    migrate(db, migrations, { targetVersion: 38 })

    expect(db.prepare('SELECT id, browser_id FROM sessions ORDER BY id').all()).toEqual([
      { id: 's1', browser_id: 'legacy:u' },
      { id: 's2', browser_id: 'legacy:u' },
      { id: 's3', browser_id: 'legacy:token:solo' },
    ])
  })

  it('rolls back cleanly', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 38 })
    migrate(db, migrations, { targetVersion: 37 })
    expect(db.prepare("SELECT name FROM pragma_table_info('sessions')").pluck().all()).not.toContain('browser_id')
  })
})
