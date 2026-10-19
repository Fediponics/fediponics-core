import { canonicalApiPath } from './canonical-api-path.js'

// Which /api/scanner requests only score accounts, without acting on them or
// saving anything. One definition for the routes (scanner-routes.ts) and for
// anything that gates on it, so the two can't drift apart.

export function isDryRunScanRequest(query: { dry_run?: unknown }, body: unknown): boolean {
  return query.dry_run === 'true' || (body as { dry_run?: unknown } | undefined)?.dry_run === true
}

// `path` is relative to /api (e.g. /scanner/preview), in any case, with or
// without a trailing slash, as Express routes them all the same way.
export function isScannerDryRun(method: string, path: string, query: { dry_run?: unknown }, body: unknown): boolean {
  if (method !== 'POST') return false
  const p = canonicalApiPath(path).replace(/\/$/, '')
  if (p === '/scanner/preview' || p === '/scanner/run-handles' || /^\/scanner\/run-account\/[^/]+$/.test(p)) return true
  return p === '/scanner/run' && isDryRunScanRequest(query, body)
}
