import Database from 'better-sqlite3'
import path from 'path'
import { SqliteAdapter, type DbClient } from './adapter.js'

const dbPath = process.env.DB_PATH ?? path.join(process.cwd(), 'masto-admin.sqlite')
const db = new Database(dbPath)

// WAL lets reads proceed during a write, so HTTP requests never block on
// a scan commit. synchronous=NORMAL is safe (only a power failure
// mid-checkpoint can corrupt it, and SQLite recovers cleanly). busy_timeout
// retries instead of throwing SQLITE_BUSY on overlapping writes.
db.pragma('journal_mode = WAL')
db.pragma('synchronous = NORMAL')
db.pragma('busy_timeout = 5000')
db.pragma('cache_size = -65536')

// The DbClient seam from DATABASE_PORTABILITY_PLAN.md step 2. New/converted
// query-module code should import this instead of the raw `db` default
// export below — the default export remains only for transaction callbacks
// and other code that must stay synchronous (better-sqlite3 requirement).
export const dbClient: DbClient = new SqliteAdapter(db)

export default db
