import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { remapLegacyMigrationVersion } from './legacy-version-remap.js'

describe('remapLegacyMigrationVersion', () => {
  it('remaps a database left at the pre-squash version 26 down to the new baseline version 1', () => {
    const db = new Database(':memory:')
    db.pragma('user_version = 26')

    remapLegacyMigrationVersion(db)

    expect(db.pragma('user_version', { simple: true })).toBe(1)
  })

  it('leaves a database that reached version 26 through the new chain alone', () => {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE scanner_action_monthly_totals (instance_id TEXT)')
    db.pragma('user_version = 26')

    remapLegacyMigrationVersion(db)

    expect(db.pragma('user_version', { simple: true })).toBe(26)
  })

  it('is a no-op for a database already at the baseline version', () => {
    const db = new Database(':memory:')
    db.pragma('user_version = 1')

    remapLegacyMigrationVersion(db)

    expect(db.pragma('user_version', { simple: true })).toBe(1)
  })

  it('leaves any other version untouched (e.g. a brand-new database at 0, or a future version)', () => {
    const db = new Database(':memory:')
    db.pragma('user_version = 0')
    remapLegacyMigrationVersion(db)
    expect(db.pragma('user_version', { simple: true })).toBe(0)

    const db2 = new Database(':memory:')
    db2.pragma('user_version = 5')
    remapLegacyMigrationVersion(db2)
    expect(db2.pragma('user_version', { simple: true })).toBe(5)
  })
})
