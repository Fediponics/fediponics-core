import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

describe('migration 035: timeline scan daily stats', () => {
  it('adds the daily table and the heartbeat, keeping existing config rows', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 34 })
    db.exec("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://a.example', 'c', 's')")
    db.exec("INSERT INTO timeline_scan_config (instance_id, enabled) VALUES ('i', 1)")
    migrate(db, migrations, { targetVersion: 35 })

    expect(db.prepare("SELECT enabled, stream_heartbeat_at, stream_posts_per_minute FROM timeline_scan_config WHERE instance_id = 'i'").get())
      .toEqual({ enabled: 1, stream_heartbeat_at: null, stream_posts_per_minute: null })
    for (const name of ['idx_timeline_scan_daily_stats_date', 'idx_timeline_scan_posts_unreported', 'idx_timeline_scan_posts_reported_at']) {
      expect(db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(name), name).toBeDefined()
    }
    db.exec("INSERT INTO timeline_scan_daily_stats (instance_id, date, posts_seen) VALUES ('i', '2026-11-22', 5)")
    expect(db.prepare('SELECT posts_seen, reports_auto, connected_seconds FROM timeline_scan_daily_stats').get())
      .toEqual({ posts_seen: 5, reports_auto: 0, connected_seconds: 0 })
  })

  it('rolls back cleanly', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 35 })
    migrate(db, migrations, { targetVersion: 34 })
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'timeline_scan_daily_stats'").get()).toBeUndefined()
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_timeline_scan_posts_unreported'").get()).toBeUndefined()
    expect(db.prepare("SELECT name FROM pragma_table_info('timeline_scan_config')").pluck().all()).not.toContain('stream_heartbeat_at')
  })
})
