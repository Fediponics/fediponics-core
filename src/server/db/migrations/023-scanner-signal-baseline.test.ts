import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'
import { LEGACY_SIGNAL_BASELINE as DEFAULTS_AT_023 } from '../../../shared/legacy-signal-baseline.js'

function databaseAtVersion(version: number): Database.Database {
  const db = new Database(':memory:')
  migrate(db, migrations, { targetVersion: version })
  return db
}

describe('LEGACY_SIGNAL_BASELINE', () => {
  // Pinned to the v22 defaults (checked against main's DEFAULT_* when this was
  // written). Editing the constant would turn signals on or off for every
  // existing instance without notice, so this hash must never be updated.
  it('is frozen', () => {
    expect(createHash('sha256').update(JSON.stringify(DEFAULTS_AT_023)).digest('hex'))
      .toBe('3b08e7d0fcd0fe0c71368074f9f14e96f59c9f9ffa3f7e152f92abcb23608982')
  })
})

describe('migration 023: give every instance a signal baseline', () => {
  const addInstance = (db: Database.Database, id: string) =>
    db.prepare(`INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, 'cid', 'csec')`).run(id, `https://${id}.example`)
  const seed = (db: Database.Database, id: string, columns: Record<string, string | number | null>) => {
    addInstance(db, id)
    const keys = Object.keys(columns)
    db.prepare(`INSERT INTO bot_scanner_config (instance_id${keys.map((k) => `, ${k}`).join('')}) VALUES (?${', ?'.repeat(keys.length)})`)
      .run(id, ...Object.values(columns))
  }
  const row = (db: Database.Database, id: string) =>
    db.prepare('SELECT * FROM bot_scanner_config WHERE instance_id = ?').get(id) as Record<string, unknown> | undefined

  it('sets the v22 defaults as the baseline for partial, empty, corrupt and missing rows', () => {
    const db = databaseAtVersion(22)
    seed(db, 'partial', { username_signals: JSON.stringify({ hex: { enabled: false, score: 30 } }) })
    seed(db, 'empty', {})
    seed(db, 'corrupt', { misc_signals: '{not json' })
    addInstance(db, 'missing')

    migrate(db, migrations, { targetVersion: 23 })

    for (const id of ['partial', 'empty', 'corrupt', 'missing']) {
      expect(JSON.parse(row(db, id)!.signal_baseline as string), id).toEqual(DEFAULTS_AT_023)
    }
  })

  it('leaves stored settings alone', () => {
    const db = databaseAtVersion(22)
    const stored = JSON.stringify({ hex: { enabled: false, score: 30 } })
    seed(db, 'scanner', { enabled: 1, silence_threshold: 60, username_signals: stored, misc_signals: '{not json' })

    migrate(db, migrations, { targetVersion: 23 })

    expect(row(db, 'scanner')).toMatchObject({ enabled: 1, silence_threshold: 60, username_signals: stored, misc_signals: '{not json', email_signals: null })
  })

  it('runs only once', () => {
    const db = databaseAtVersion(23)
    seed(db, 'later', {})

    migrate(db, migrations, { targetVersion: 23 })

    expect(row(db, 'later')!.signal_baseline).toBeNull()
  })
})
