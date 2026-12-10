import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

function at32() {
  const db = new Database(':memory:')
  migrate(db, migrations, { targetVersion: 32 })
  const post = db.prepare(`INSERT INTO timeline_scan_posts (id, instance_id, source, status_id, state, report_id, report_rule_id, reported_at, decided_by)
    VALUES (?, 'i', ?, ?, ?, ?, ?, ?, ?)`)
  const rule = db.prepare("INSERT INTO timeline_scan_post_rules (post_id, rule_id, rule_name, matched_group) VALUES (?, ?, 'n', 0)")
  return { db, post, rule }
}

describe('migration 033: compact timeline scan posts', () => {
  it('merges a post left as a test and a stream row, keeping a report and every rule match', () => {
    const { db, post, rule } = at32()
    post.run(1, 'stream', 's1', 'pending', null, null, null, null)
    // Reported only from a test run: the stream row takes the report, and the rule it was reported under.
    post.run(2, 'test', 's2', 'reported', 'rep2', 'r2', 100, 'u1')
    post.run(3, 'stream', 's2', 'pending', null, null, null, null)
    // Reported both ways: the stream row keeps its own report.
    post.run(4, 'test', 's4', 'reported', 'rep4', 'r1', 200, 'u1')
    post.run(5, 'stream', 's4', 'reported', 'rep5', 'r1', 300, null)
    // A reported test row on its own stays.
    post.run(6, 'test', 's6', 'reported', 'rep6', 'r1', 400, 'u1')
    for (const [id, r] of [[1, 'r1'], [2, 'r2'], [3, 'r1'], [4, 'r1'], [5, 'r1'], [6, 'r1']] as const) rule.run(id, r)
    migrate(db, migrations, { targetVersion: 33 })

    expect(db.prepare("SELECT name FROM pragma_table_info('timeline_scan_posts')").pluck().all()).not.toContain('source')
    expect(db.prepare('SELECT id, status_id, state, report_id, report_rule_id FROM timeline_scan_posts ORDER BY id').all()).toEqual([
      { id: 1, status_id: 's1', state: 'pending', report_id: null, report_rule_id: null },
      { id: 3, status_id: 's2', state: 'reported', report_id: 'rep2', report_rule_id: 'r2' },
      { id: 5, status_id: 's4', state: 'reported', report_id: 'rep5', report_rule_id: 'r1' },
      { id: 6, status_id: 's6', state: 'reported', report_id: 'rep6', report_rule_id: 'r1' },
    ])
    expect(db.prepare('SELECT post_id, rule_id FROM timeline_scan_post_rules ORDER BY post_id, rule_id').all()).toEqual([
      { post_id: 1, rule_id: 'r1' }, { post_id: 3, rule_id: 'r1' }, { post_id: 3, rule_id: 'r2' },
      { post_id: 5, rule_id: 'r1' }, { post_id: 6, rule_id: 'r1' },
    ])
    expect(() => db.prepare("INSERT INTO timeline_scan_posts (instance_id, status_id, state) VALUES ('i', 's1', 'pending')").run())
      .toThrow(/UNIQUE/)
  })

  it('never hands out a deleted post\'s id again, and deletes rule rows with their post', () => {
    const { db, post, rule } = at32()
    for (let id = 1; id <= 10; id++) post.run(id, 'stream', `s${id}`, 'pending', null, null, null, null)
    db.prepare('DELETE FROM timeline_scan_posts WHERE id > 8').run()
    rule.run(8, 'r1')
    migrate(db, migrations, { targetVersion: 33 })

    expect(db.prepare("INSERT INTO timeline_scan_posts (instance_id, status_id, state) VALUES ('i', 'new', 'pending')").run().lastInsertRowid)
      .toBe(11)
    db.prepare('DELETE FROM timeline_scan_posts WHERE id = 8').run()
    expect(db.prepare('SELECT COUNT(*) FROM timeline_scan_post_rules').pluck().get()).toBe(0)
  })

  it('serves the review count and the dismissed list from small partial indexes, and goes back down', () => {
    const { db, post, rule } = at32()
    post.run(1, 'stream', 's1', 'pending', null, null, null, null)
    rule.run(1, 'r1')
    migrate(db, migrations, { targetVersion: 33 })

    const plan = (sql: string) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('i') as { detail: string }[]).map((r) => r.detail).join(' ')
    expect(plan("SELECT COUNT(*) FROM timeline_scan_posts WHERE instance_id = ? AND state IN ('pending', 'failed') AND status_deleted_at IS NULL"))
      .toMatch(/idx_timeline_scan_posts_review/)
    expect(plan("SELECT * FROM timeline_scan_posts WHERE instance_id = ? AND state = 'dismissed' ORDER BY id DESC LIMIT 100"))
      .toMatch(/idx_timeline_scan_posts_dismissed/)

    migrate(db, migrations, { targetVersion: 32 })
    expect(db.prepare('SELECT id, source FROM timeline_scan_posts').all()).toEqual([{ id: 1, source: 'stream' }])
    expect(db.prepare('SELECT post_id FROM timeline_scan_post_rules').pluck().all()).toEqual([1])
  })
})
