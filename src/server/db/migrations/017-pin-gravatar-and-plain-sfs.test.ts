import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

function databaseAtVersion(version: number): Database.Database {
  const db = new Database(':memory:')
  migrate(db, migrations, { targetVersion: version })
  return db
}

describe('migration 017: pin Gravatar and plain Stop Forum Spam lookups for existing scanner configs', () => {
  const seed = (db: Database.Database, id: string, emailSignals: string | null) => {
    db.prepare(`INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, 'cid', 'csec')`).run(id, `https://${id}.example`)
    db.prepare('INSERT INTO bot_scanner_config (instance_id, email_signals) VALUES (?, ?)').run(id, emailSignals)
  }
  const stored = (db: Database.Database, id: string) =>
    JSON.parse((db.prepare('SELECT email_signals FROM bot_scanner_config WHERE instance_id = ?').get(id) as { email_signals: string }).email_signals) as Record<string, unknown>

  const gravatar = { enabled: true, score: 10 }

  it('writes the old Gravatar default for configs that never stored the check', () => {
    const db = databaseAtVersion(16)
    seed(db, 'unset', null)
    seed(db, 'partial', JSON.stringify({ noMx: { enabled: false, score: 10 } }))
    seed(db, 'chosen', JSON.stringify({ gravatar: { enabled: false, score: 25 } }))

    migrate(db, migrations, { targetVersion: 17 })

    expect(stored(db, 'unset')).toEqual({ gravatar })
    expect(stored(db, 'partial')).toEqual({ noMx: { enabled: false, score: 10 }, gravatar })
    expect(stored(db, 'chosen')).toEqual({ gravatar: { enabled: false, score: 25 } })
  })

  it('keeps plain lookups where Stop Forum Spam is on, and leaves a disabled check to pick up hashing', () => {
    const db = databaseAtVersion(16)
    seed(db, 'on', JSON.stringify({ gravatar, stopForumSpam: { enabled: true, score: 60, useBlacklist: true } }))
    seed(db, 'off', JSON.stringify({ gravatar, stopForumSpam: { enabled: false, score: 100, useBlacklist: false } }))
    seed(db, 'hashed', JSON.stringify({ gravatar, stopForumSpam: { enabled: true, score: 100, useBlacklist: false, hashEmail: true } }))

    migrate(db, migrations, { targetVersion: 17 })

    expect(stored(db, 'on').stopForumSpam).toEqual({ enabled: true, score: 60, useBlacklist: true, hashEmail: false })
    expect(stored(db, 'off').stopForumSpam).toEqual({ enabled: false, score: 100, useBlacklist: false })
    expect(stored(db, 'hashed').stopForumSpam).toEqual({ enabled: true, score: 100, useBlacklist: false, hashEmail: true })
  })
})
