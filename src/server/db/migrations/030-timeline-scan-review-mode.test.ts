import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

describe('migration 030: timeline scan review mode', () => {
  it('renames dry-run rules to review only, keeps reporting rules and every other field, and makes review the default', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 29 })
    const add = db.prepare(`INSERT INTO timeline_scan_rules (id, instance_id, name, mode, groups, report_comment, posts_checked)
      VALUES (?, 'i', ?, ?, '[]', 'c', ?)`)
    add.run('a', 'first', 'dry_run', 40)
    add.run('b', 'second', 'report', 300)
    migrate(db, migrations, { targetVersion: 30 })
    db.prepare(`INSERT INTO timeline_scan_rules (id, instance_id, name, groups, report_comment) VALUES ('c', 'i', 'third', '[]', '')`).run()

    expect(db.prepare('SELECT id, name, mode, posts_checked FROM timeline_scan_rules ORDER BY rowid').all()).toEqual([
      { id: 'a', name: 'first', mode: 'review', posts_checked: 40 },
      { id: 'b', name: 'second', mode: 'report', posts_checked: 300 },
      { id: 'c', name: 'third', mode: 'review', posts_checked: 0 },
    ])
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'timeline_scan_rules' AND sql IS NOT NULL").pluck().all())
      .toEqual(['idx_timeline_scan_rules_instance'])
  })
})
