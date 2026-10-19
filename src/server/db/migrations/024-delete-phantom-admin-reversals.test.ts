import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

const at = (iso: string) => Math.floor(Date.parse(iso) / 1000)

function seed(rows: Array<[account: string, action: string, source: string, when: string, actor?: string]>) {
  const db = new Database(':memory:')
  migrate(db, migrations, { targetVersion: 23 })
  db.prepare(`INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://a.social', 'cid', 'csec')`).run()
  const insert = db.prepare('INSERT INTO scanner_actions (instance_id, account_id, action, source, actor_username, actioned_at) VALUES (?, ?, ?, ?, ?, ?)')
  for (const [account, action, source, when, actor] of rows) insert.run('i', account, action, source, actor ?? null, at(when))
  return db
}

const remaining = (db: Database.Database, account: string) =>
  (db.prepare('SELECT action, source FROM scanner_actions WHERE account_id = ? ORDER BY id').all(account) as { action: string; source: string }[])
    .map((r) => `${r.source}:${r.action}`)

describe('migration 024: delete phantom admin reversals', () => {
  it('deletes a reversal logged with the scanner action, and the re-action after it', () => {
    const db = seed([
      ['1', 'silenced', 'scanner', '2026-10-18T08:59:00Z'],
      ['1', 'unsilenced', 'admin', '2026-10-18T08:59:20Z'],
      ['1', 'silenced', 'admin', '2026-10-18T09:19:00Z'],
      ['1', 'suspended', 'scanner', '2026-10-18T10:39:00Z'],
      ['1', 'unsuspended', 'admin', '2026-10-18T10:39:30Z'],
      ['2', 'frozen', 'scanner', '2026-10-18T03:59:00Z'],
      ['2', 'unfrozen', 'admin', '2026-10-18T04:03:00Z'],
      ['2', 'frozen', 'admin', '2026-10-18T04:19:00Z'],
    ])
    migrate(db, migrations, { targetVersion: 24 })
    expect(remaining(db, '1')).toEqual(['scanner:silenced', 'scanner:suspended'])
    expect(remaining(db, '2')).toEqual(['scanner:frozen'])
  })

  it('keeps reversals a later scan detected, ones a moderator made in the app, and older rows', () => {
    const db = seed([
      ['3', 'suspended', 'scanner', '2026-10-18T08:00:00Z'],
      ['3', 'unsuspended', 'admin', '2026-10-18T08:20:00Z'],
      ['4', 'silenced', 'scanner', '2026-10-18T08:00:00Z'],
      ['4', 'unsilenced', 'admin', '2026-10-18T08:00:30Z', 'mod'],
      ['5', 'frozen', 'scanner', '2026-10-11T08:00:00Z'],
      ['5', 'unfrozen', 'admin', '2026-10-11T08:00:30Z'],
    ])
    migrate(db, migrations, { targetVersion: 24 })
    expect(remaining(db, '3')).toEqual(['scanner:suspended', 'admin:unsuspended'])
    expect(remaining(db, '4')).toEqual(['scanner:silenced', 'admin:unsilenced'])
    expect(remaining(db, '5')).toEqual(['scanner:frozen', 'admin:unfrozen'])
  })

  it('keeps the row after a phantom reversal when it is a different action', () => {
    const db = seed([
      ['6', 'silenced', 'scanner', '2026-10-18T08:00:00Z'],
      ['6', 'unsilenced', 'admin', '2026-10-18T08:00:10Z'],
      ['6', 'suspended', 'admin', '2026-10-18T08:20:00Z'],
    ])
    migrate(db, migrations, { targetVersion: 24 })
    expect(remaining(db, '6')).toEqual(['scanner:silenced', 'admin:suspended'])
  })
})
