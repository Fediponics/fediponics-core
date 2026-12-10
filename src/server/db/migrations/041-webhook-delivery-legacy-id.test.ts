import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

const columns = (db: Database.Database, table: string) =>
  db.prepare(`SELECT name FROM pragma_table_info('${table}')`).pluck().all()

describe('migration 041: webhook delivery legacy id', () => {
  it('marks existing deliveries as not via a legacy id', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 40 })
    db.prepare("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://a.example', 'c', 's')").run()
    db.prepare("INSERT INTO webhook_deliveries (instance_id, signature_present, signature_valid, outcome) VALUES ('i', 1, 1, 'processed')").run()
    migrate(db, migrations, { targetVersion: 41 })

    expect(db.prepare('SELECT via_legacy_id FROM webhook_deliveries').pluck().get()).toBe(0)
  })

  it('rolls back cleanly', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 41 })
    migrate(db, migrations, { targetVersion: 40 })
    expect(columns(db, 'webhook_deliveries')).not.toContain('via_legacy_id')
  })
})
