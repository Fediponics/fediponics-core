import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// The cache is now keyed by a hash of the domain. Rows keyed by the plain
// domain can no longer be found, so they go; lookups refill the cache.
export const migration: IMigration = {
  version: 22,
  up(db: Database.Database) {
    db.exec('DELETE FROM domain_rdap_cache')
  },
  // A cache: nothing to restore.
  down() {},
}
