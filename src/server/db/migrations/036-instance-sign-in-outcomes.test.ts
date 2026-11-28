import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate } from '@blackglory/better-sqlite3-migrations'
import { migrations } from './index.js'

const COLUMNS = ['sign_in_started_at', 'sign_in_failures', 'last_sign_in_failure', 'last_sign_in_failure_at']
const columnsOf = (db: Database.Database) => db.prepare("SELECT name FROM pragma_table_info('instances')").pluck().all()

describe('migration 036: instance sign-in outcomes', () => {
  it('adds the columns, with existing instances at no recorded outcome', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 35 })
    db.exec("INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES ('i', 'https://a.example', 'c', 's')")
    migrate(db, migrations, { targetVersion: 36 })

    expect(db.prepare(`SELECT ${COLUMNS.join(', ')} FROM instances WHERE id = 'i'`).get()).toEqual({
      sign_in_started_at: null, sign_in_failures: 0, last_sign_in_failure: null, last_sign_in_failure_at: null,
    })
  })

  it('rolls back cleanly', () => {
    const db = new Database(':memory:')
    migrate(db, migrations, { targetVersion: 36 })
    migrate(db, migrations, { targetVersion: 35 })
    for (const column of COLUMNS) expect(columnsOf(db)).not.toContain(column)
  })
})
