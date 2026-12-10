import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

describe('migration 037: instances turned away', () => {
  it('carries over a turn-away already recorded as the last failure, and nothing else', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 36 })
    const insert = db.prepare(`INSERT INTO instances (id, instance_url, client_id, client_secret, last_sign_in_failure, last_sign_in_failure_at)
      VALUES (?, ?, 'c', 's', ?, ?)`)
    insert.run('invite', 'https://a.example', 'invite_required', 100)
    insert.run('cancel', 'https://b.example', 'oauth_cancelled', 200)
    migrate(db, migrations, { targetVersion: 37 })

    const turnedAway = db.prepare('SELECT turned_away_at, turned_away_reason FROM instances WHERE id = ?')
    expect(turnedAway.get('invite')).toEqual({ turned_away_at: 100, turned_away_reason: 'invite_required' })
    expect(turnedAway.get('cancel')).toEqual({ turned_away_at: null, turned_away_reason: null })
  })

  it('rolls back cleanly', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 37 })
    migrate(db, migrations, { targetVersion: 36 })
    const columns = db.prepare("SELECT name FROM pragma_table_info('instances')").pluck().all()
    expect(columns).not.toContain('turned_away_at')
    expect(columns).not.toContain('turned_away_reason')
  })
})
