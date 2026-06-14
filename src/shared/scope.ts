// Mastodon OAuth scope helpers. Shared between server (gating) and client
// (UI labelling) so the scope hierarchy lives in exactly one place.

// True if the granted `scope` string satisfies the specific `needed` scope.
// `write` is Mastodon's catch-all user-write scope and covers any `write:*`
// subscope; `admin:write` is independent and only covers admin actions.
// Pass the most specific scope your action requires.
export function tokenHasScope(scope: string | null | undefined, needed: string): boolean {
  if (!scope) return false
  const parts = scope.split(/\s+/).filter(Boolean)
  if (parts.includes(needed)) return true
  if (needed.startsWith('write:') && parts.includes('write')) return true
  return false
}

// True if any write scope is granted. Used by UI to label the session as
// read-only vs read+write — NOT for per-action gating (which needs the
// scope-specific `tokenHasScope` above so a `write:statuses`-only token
// doesn't appear capable of admin actions).
export function tokenHasAnyWriteScope(scope: string | null | undefined): boolean {
  if (!scope) return false
  return scope.split(/\s+/).some(p => p === 'write' || p === 'admin:write' || p.startsWith('write:'))
}
