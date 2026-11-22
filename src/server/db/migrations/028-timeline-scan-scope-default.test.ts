import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

describe('migration 028: timeline scan scope default', () => {
  it('makes new config rows scan both, and keeps existing rows as they are', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 27 })
    db.prepare("INSERT INTO timeline_scan_config (instance_id, enabled, posts_seen) VALUES ('old', 1, 12)").run()
    migrate(db, migrations, { targetVersion: 28 })
    db.prepare("INSERT INTO timeline_scan_config (instance_id) VALUES ('new')").run()
    const scope = (id: string) => db.prepare('SELECT scope FROM timeline_scan_config WHERE instance_id = ?').pluck().get(id)
    expect(scope('old')).toBe('remote')
    expect(scope('new')).toBe('all')
    expect(db.prepare("SELECT enabled, posts_seen FROM timeline_scan_config WHERE instance_id = 'old'").get()).toEqual({ enabled: 1, posts_seen: 12 })
  })
})
