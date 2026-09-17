// Current time in whole unix seconds, matching the column type every
// `_at`/`_seconds` timestamp column already uses. Bound as an ordinary query
// parameter instead of relying on SQLite's unixepoch() so query text carries
// no DB-side "now" function at all — portable to any engine with zero
// per-dialect translation (see DATABASE_PORTABILITY_PLAN.md).
export function nowUnix(): number {
  return Math.floor(Date.now() / 1000)
}
