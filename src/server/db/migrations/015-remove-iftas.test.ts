import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

function databaseAtVersion(version: number): Database.Database {
  const db = new Database(':memory:')
  migrate(db, migrations, { targetVersion: version })
  return db
}

function iftasTables(db: Database.Database): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%iftas%'`).all() as { name: string }[]).map(r => r.name)
}

describe('migration 015: remove IFTAS', () => {
  it('drops every IFTAS table and index, including ones holding rows', () => {
    const db = databaseAtVersion(14)
    db.prepare(`INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i1', 'https://a.example', 'cid', 'csec')`).run()
    db.prepare(`INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES ('t1', 'i1', 'tok', 'Bearer', 'admin:read')`).run()
    db.prepare(`INSERT INTO iftas_list_entries (list_id, domain, severity) VALUES ('dni', 'bad.example', 'suspend')`).run()
    db.prepare(`INSERT INTO iftas_subscriptions (instance_id, list_id) VALUES ('i1', 'dni')`).run()
    db.prepare(`INSERT INTO iftas_domain_actions (id, instance_id, list_ids, domain, kind) VALUES ('a1', 'i1', '["dni"]', 'bad.example', 'block')`).run()
    db.prepare(`INSERT INTO iftas_instance_config (instance_id, preferred_token_id) VALUES ('i1', 't1')`).run()
    db.prepare(`INSERT INTO iftas_pending_retractions (list_id, instance_id, domain) VALUES ('dni', 'i1', 'bad.example')`).run()
    expect(iftasTables(db).length).toBeGreaterThan(0)

    migrate(db, migrations)

    expect(iftasTables(db)).toEqual([])
    expect(db.pragma('foreign_key_check')).toEqual([])
    // The token an instance had pinned for IFTAS is deletable again.
    expect(() => db.prepare(`DELETE FROM tokens WHERE id = 't1'`).run()).not.toThrow()
  })

  it('strips the IFTAS event kind from notification channels, disabling ones left with nothing', () => {
    const db = databaseAtVersion(14)
    db.prepare(`INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i1', 'https://a.example', 'cid', 'csec')`).run()
    const insert = db.prepare(`INSERT INTO notification_channels (id, instance_id, kind, label, webhook_url, events) VALUES (?, 'i1', 'slack', 'c', 'https://hooks.example/x', ?)`)
    insert.run(1, '["scanner_action","iftas_sync_error"]')
    insert.run(2, '["iftas_sync_error"]')
    insert.run(3, '["account_registered"]')

    migrate(db, migrations)

    const rows = db.prepare('SELECT id, events, enabled FROM notification_channels ORDER BY id').all()
    expect(rows).toEqual([
      { id: 1, events: '["scanner_action"]', enabled: 1 },
      { id: 2, events: '["scanner_action"]', enabled: 0 },
      { id: 3, events: '["account_registered"]', enabled: 1 },
    ])
  })

  it('runs cleanly on a fresh database', () => {
    const db = new Database(':memory:')
    migrate(db, migrations)
    expect(iftasTables(db)).toEqual([])
  })
})
