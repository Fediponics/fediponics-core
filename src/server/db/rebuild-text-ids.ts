import type Database from 'better-sqlite3'

// Helpers for the one-off "integer PK -> UUID" migration (folded into the
// baseline migration; still used by the SaaS setup rebuild).
//
// INTEGER PRIMARY KEY is a rowid alias, so retyping an id/FK to TEXT means
// rebuilding the table (new table, TEXT column, copy + translate rows,
// drop + rename). Reads the table's own CREATE statement from
// sqlite_master rather than hand-enumerating columns on wide tables.
//
// Run inside a transaction with `PRAGMA defer_foreign_keys = ON` — FK
// enforcement is on by default, and dropping a referenced table mid-rebuild
// otherwise fails.

// Rewrites a CREATE TABLE statement so the named columns are TEXT instead
// of INTEGER (dropping AUTOINCREMENT, valid only on an INTEGER rowid
// alias), and renames the table to `${name}_new`. Pure + exported for tests.
export function rewriteCreateTableSql(sql: string, table: string, textColumns: readonly string[]): string {
  let out = sql
  for (const col of textColumns) {
    // `\b${col}\b` won't match `app_user_id` when col is `id` because `_` is a
    // word char (no boundary before the trailing `id`), so each column name is
    // matched exactly.
    const typeDecl = new RegExp(`\\b${col}\\s+INTEGER\\b`, 'g')
    out = out.replace(typeDecl, `${col} TEXT`)
    // Strip the now-invalid AUTOINCREMENT keyword left after retyping a PK.
    const autoinc = new RegExp(`(\\b${col}\\s+TEXT\\s+PRIMARY\\s+KEY)\\s+AUTOINCREMENT`, 'g')
    out = out.replace(autoinc, '$1')
  }
  // Rename the table in the DDL. Handles `CREATE TABLE x`, `CREATE TABLE "x"`,
  // and `CREATE TABLE IF NOT EXISTS x`.
  const rename = new RegExp(`(CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?)"?${table}"?`, 'i')
  out = out.replace(rename, `$1${table}_new`)
  return out
}

// Rebuild `table` so each column in `columnToMap` is retyped to TEXT and
// its integer values are translated to the UUIDs recorded in the given map
// table (`old_id INTEGER PRIMARY KEY, new_id TEXT`). Columns not listed
// are copied verbatim. Indexes are recreated from the originals. Assumes
// the caller already holds a write transaction.
export function rebuildTableWithTextIds(
  db: Database.Database,
  table: string,
  columnToMap: Record<string, string>,
): void {
  const cols = Object.keys(columnToMap)

  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table) as { sql: string } | undefined
  if (!row) throw new Error(`rebuildTableWithTextIds: table not found: ${table}`)
  const { sql } = row

  // Explicit CREATE INDEX statements (sql IS NOT NULL); auto-indexes from
  // UNIQUE/PK constraints are recreated by the table's own DDL.
  const indexes = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL`)
    .all(table) as { sql: string }[]

  db.exec(rewriteCreateTableSql(sql, table, cols))
  db.exec(`INSERT INTO ${table}_new SELECT * FROM ${table}`)

  for (const col of cols) {
    const map = columnToMap[col]
    // old_id = CAST(...) because `SELECT *` stored the former integer id into the
    // now-TEXT column as the string "5"; CAST brings it back to match the map's
    // integer old_id. NULLs (nullable FKs) are left untouched.
    db.exec(
      `UPDATE ${table}_new
         SET ${col} = (SELECT new_id FROM ${map} WHERE old_id = CAST(${table}_new.${col} AS INTEGER))
       WHERE ${col} IS NOT NULL`,
    )
  }

  db.exec(`DROP TABLE ${table}`)
  db.exec(`ALTER TABLE ${table}_new RENAME TO ${table}`)
  for (const { sql: indexSql } of indexes) db.exec(indexSql)
}

// Build a `${entity}` -> UUID map table named `_id_map_${entity}` from the given
// source table's integer `id` column, assigning a fresh UUID per row. Returns the
// map table name. `newId` is injected so the migration can pass newId().
export function buildIdMap(
  db: Database.Database,
  sourceTable: string,
  mapTable: string,
  newId: () => string,
): void {
  db.exec(`CREATE TABLE ${mapTable} (old_id INTEGER PRIMARY KEY, new_id TEXT NOT NULL)`)
  const ids = db.prepare(`SELECT id FROM ${sourceTable}`).all() as { id: number }[]
  const insert = db.prepare(`INSERT INTO ${mapTable} (old_id, new_id) VALUES (?, ?)`)
  for (const { id } of ids) insert.run(id, newId())
}
