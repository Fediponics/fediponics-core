import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

describe('migration 031: timeline scan test posts', () => {
  it('moves reported test matches to the live ones and deletes the rest, with their rule rows', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 30 })
    const add = db.prepare("INSERT INTO timeline_scan_posts (id, instance_id, source, status_id, state) VALUES (?, 'i', ?, ?, ?)")
    add.run(1, 'test', 's1', 'reported')
    add.run(2, 'test', 's2', 'pending')
    add.run(3, 'test', 's3', 'reported')
    add.run(4, 'stream', 's3', 'pending')
    add.run(5, 'stream', 's5', 'pending')
    const rule = db.prepare("INSERT INTO timeline_scan_post_rules (post_id, instance_id, rule_id, rule_name, matched_group) VALUES (?, 'i', 'r', 'n', 0)")
    for (const id of [1, 2, 5]) rule.run(id)
    migrate(db, migrations, { targetVersion: 31 })

    expect(db.prepare('SELECT id, source, state FROM timeline_scan_posts ORDER BY id').all()).toEqual([
      { id: 1, source: 'stream', state: 'reported' },
      { id: 3, source: 'test', state: 'reported' },
      { id: 4, source: 'stream', state: 'pending' },
      { id: 5, source: 'stream', state: 'pending' },
    ])
    expect(db.prepare('SELECT post_id FROM timeline_scan_post_rules ORDER BY post_id').pluck().all()).toEqual([1, 5])
  })
})
