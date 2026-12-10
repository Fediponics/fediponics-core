import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

describe('migration 032: compact timeline scan post rules', () => {
  it('keeps every row without instance_id or a rowid, and restores both on the way down', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 31 })
    db.prepare("INSERT INTO timeline_scan_posts (id, instance_id, source, status_id, state) VALUES (1, 'i', 'stream', 's1', 'pending')").run()
    const add = db.prepare("INSERT INTO timeline_scan_post_rules (post_id, instance_id, rule_id, rule_name, matched_group) VALUES (1, 'i', ?, ?, ?)")
    add.run('r1', 'first', 0)
    add.run('r2', 'second', 1)
    migrate(db, migrations, { targetVersion: 32 })

    const columns = () => (db.prepare("SELECT name FROM pragma_table_info('timeline_scan_post_rules')").pluck().all() as string[])
    expect(columns()).toEqual(['post_id', 'rule_id', 'rule_name', 'matched_group'])
    expect(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'timeline_scan_post_rules'").pluck().get()).toMatch(/WITHOUT ROWID/)
    // The primary key is the table itself, so there's no index beside it.
    expect(db.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND tbl_name = 'timeline_scan_post_rules'").pluck().get()).toBe(0)
    expect(db.prepare('SELECT rule_id, rule_name, matched_group FROM timeline_scan_post_rules ORDER BY rule_id').all()).toEqual([
      { rule_id: 'r1', rule_name: 'first', matched_group: 0 },
      { rule_id: 'r2', rule_name: 'second', matched_group: 1 },
    ])

    migrate(db, migrations, { targetVersion: 31 })
    expect(columns()).toEqual(['post_id', 'instance_id', 'rule_id', 'rule_name', 'matched_group'])
    expect(db.prepare('SELECT DISTINCT instance_id FROM timeline_scan_post_rules').pluck().all()).toEqual(['i'])
  })
})
