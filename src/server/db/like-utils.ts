// Escapes SQL LIKE wildcards (% and _) so a literal wildcard character in
// user input matches literally. Pair with `ESCAPE '\'` in the query.
//
// Case-insensitive searches should wrap both sides in SQL `LOWER(...)`
// (`LOWER(col) LIKE LOWER(?)`) rather than pre-lowering the JS-side pattern
// with `.toLowerCase()`. SQLite's `LOWER()` only folds ASCII, while JS's
// `.toLowerCase()` is Unicode-aware — pre-lowering in JS would compare a
// fully-folded pattern against a partially-folded column and silently miss
// non-ASCII-uppercase values. Applying the same `LOWER()` to both sides
// keeps them consistent regardless of which engine's fold behavior is in
// play (see DATABASE_PORTABILITY_PLAN.md).
export function escapeLikePattern(v: string): string {
  return v.replace(/[\\%_]/g, '\\$&')
}
