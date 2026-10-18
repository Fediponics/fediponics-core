import type Database from 'better-sqlite3'

// On 2026-08-22 the 26-step migration chain was squashed into a single
// baseline (version 1) producing the identical schema. A database that
// already ran the old chain sits at user_version 26, now *higher* than
// the new max version, so migrate()'s throwOnNewerVersion guard would
// refuse to boot. Remaps it down automatically (rather than a manual
// PRAGMA reset as a deploy step) before migrate() runs. Fires once —
// after it runs, user_version is 1.
const LEGACY_VERSION = 26
const BASELINE_VERSION = 1
// Created by migration 021, after the squash, so the old chain never had it.
// A database at 26 that has it reached 26 through the new chain.
const POST_SQUASH_TABLE = 'scanner_action_monthly_totals'

export function remapLegacyMigrationVersion(db: Database.Database): void {
  const currentVersion = db.pragma('user_version', { simple: true }) as number
  if (currentVersion !== LEGACY_VERSION) return
  const postSquash = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(POST_SQUASH_TABLE)
  if (!postSquash) db.pragma(`user_version = ${BASELINE_VERSION}`)
}
