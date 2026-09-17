import type Database from 'better-sqlite3'

// The seam described in DATABASE_PORTABILITY_PLAN.md step 2: query modules
// should depend on this interface, not on better-sqlite3's own API shape, so
// a future Postgres/Neon adapter (gated behind DATABASE_URL, see step 6) is
// an additive second implementation rather than a rewrite of every module.
//
// Every method here is async even though SqliteAdapter below still resolves
// synchronously under the hood — that's the point of step 1's async
// conversion: call sites are already shaped for a genuinely async driver.
export type QueryParams = unknown[] | Record<string, unknown>

export interface RunResult {
  changes: number
  lastInsertRowid: number | bigint
}

// Given to a transaction() callback. Deliberately synchronous:
// better-sqlite3 requires its transaction callbacks to stay plain sync
// functions (awaiting mid-transaction would release the write lock before
// the callback finishes), so this can't just be DbClient again. This
// formalizes the *Sync-helper pattern already used at call sites like
// account-scan-results.ts's commitScanSnapshot.
export interface SyncQueryable {
  get<T = unknown>(sql: string, params?: QueryParams): T | undefined
  all<T = unknown>(sql: string, params?: QueryParams): T[]
  run(sql: string, params?: QueryParams): RunResult
}

export type TransactionMode = 'deferred' | 'immediate' | 'exclusive'

export interface DbClient {
  get<T = unknown>(sql: string, params?: QueryParams): Promise<T | undefined>
  all<T = unknown>(sql: string, params?: QueryParams): Promise<T[]>
  run(sql: string, params?: QueryParams): Promise<RunResult>
  exec(sql: string): Promise<void>
  transaction<T>(fn: (tx: SyncQueryable) => T, mode?: TransactionMode): Promise<T>
}

function bindAndGet<T>(sqlite: Database.Database, sql: string, params?: QueryParams): T | undefined {
  const stmt = sqlite.prepare(sql)
  return (Array.isArray(params) ? stmt.get(...params) : params ? stmt.get(params) : stmt.get()) as T | undefined
}

function bindAndAll<T>(sqlite: Database.Database, sql: string, params?: QueryParams): T[] {
  const stmt = sqlite.prepare(sql)
  return (Array.isArray(params) ? stmt.all(...params) : params ? stmt.all(params) : stmt.all()) as T[]
}

function bindAndRun(sqlite: Database.Database, sql: string, params?: QueryParams): RunResult {
  const stmt = sqlite.prepare(sql)
  return Array.isArray(params) ? stmt.run(...params) : params ? stmt.run(params) : stmt.run()
}

function syncQueryable(sqlite: Database.Database): SyncQueryable {
  return {
    get: (sql, params) => bindAndGet(sqlite, sql, params),
    all: (sql, params) => bindAndAll(sqlite, sql, params),
    run: (sql, params) => bindAndRun(sqlite, sql, params),
  }
}

// The only DbClient implementation today, wrapping the single process-lifetime
// better-sqlite3 handle from client.ts.
export class SqliteAdapter implements DbClient {
  constructor(private readonly sqlite: Database.Database) {}

  async get<T = unknown>(sql: string, params?: QueryParams): Promise<T | undefined> {
    return bindAndGet<T>(this.sqlite, sql, params)
  }

  async all<T = unknown>(sql: string, params?: QueryParams): Promise<T[]> {
    return bindAndAll<T>(this.sqlite, sql, params)
  }

  async run(sql: string, params?: QueryParams): Promise<RunResult> {
    return bindAndRun(this.sqlite, sql, params)
  }

  async exec(sql: string): Promise<void> {
    this.sqlite.exec(sql)
  }

  async transaction<T>(fn: (tx: SyncQueryable) => T, mode: TransactionMode = 'deferred'): Promise<T> {
    const tx = syncQueryable(this.sqlite)
    const wrapped = this.sqlite.transaction((): T => fn(tx))
    if (mode === 'immediate') return wrapped.immediate()
    if (mode === 'exclusive') return wrapped.exclusive()
    return wrapped()
  }
}
