import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

function databaseAtVersion(version: number): Database.Database {
  const db = new Database(':memory:')
  migrate(db, migrations, { targetVersion: version })
  return db
}

describe('migration 020: pin the Tor exit node check for existing scanner configs', () => {
  const seed = (db: Database.Database, id: string, ipSignals: string | null) => {
    db.prepare(`INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, 'cid', 'csec')`).run(id, `https://${id}.example`)
    db.prepare('INSERT INTO bot_scanner_config (instance_id, ip_signals) VALUES (?, ?)').run(id, ipSignals)
  }
  const stored = (db: Database.Database, id: string) =>
    JSON.parse((db.prepare('SELECT ip_signals FROM bot_scanner_config WHERE instance_id = ?').get(id) as { ip_signals: string }).ip_signals) as Record<string, unknown>

  it('writes the old default for configs that never stored the check', () => {
    const db = databaseAtVersion(19)
    seed(db, 'unset', null)
    seed(db, 'partial', JSON.stringify({ sharedIp: { enabled: false, score: 30 } }))
    seed(db, 'corrupt', '{not json')

    migrate(db, migrations, { targetVersion: 20 })

    const pinned = { enabled: true, score: 35 }
    expect(stored(db, 'unset')).toEqual({ torExit: pinned })
    expect(stored(db, 'partial')).toEqual({ sharedIp: { enabled: false, score: 30 }, torExit: pinned })
    expect(stored(db, 'corrupt')).toEqual({ torExit: pinned })
  })

  it('leaves an explicit choice alone, on or off', () => {
    const db = databaseAtVersion(19)
    const off = { torExit: { enabled: false, score: 35 } }
    const on = { torExit: { enabled: true, score: 50 } }
    seed(db, 'off', JSON.stringify(off))
    seed(db, 'on', JSON.stringify(on))

    migrate(db, migrations, { targetVersion: 20 })

    expect(stored(db, 'off')).toEqual(off)
    expect(stored(db, 'on')).toEqual(on)
  })
})
