import { canonicalApiPath } from './canonical-api-path.js'
import { DRY_RUN_SCOPES, MAX_MATCH_LENGTH, classifyMatch, isDay, matchError, zonedDayStartMs, type DryRunMatch, type DryRunScope } from '../shared/dry-run-filter.js'

// Which /api/scanner requests only score accounts, without acting on them or
// saving anything. One definition for the routes (scanner-routes.ts) and for
// anything that gates on it, so the two can't drift apart.

export function isDryRunScanRequest(query: { dry_run?: unknown }, body: unknown): boolean {
  return query.dry_run === 'true' || (body as { dry_run?: unknown } | undefined)?.dry_run === true
}

export type { DryRunScope }

// Absent means 'recent'; anything unrecognised is null so the route can 400.
export function parseDryRunScope(value: unknown): DryRunScope | null {
  if (value === undefined) return 'recent'
  return (DRY_RUN_SCOPES as readonly unknown[]).includes(value) ? value as DryRunScope : null
}

// Signup days (inclusive, scanner time zone) and/or a match.
export interface DryRunFilter {
  fromDay?: string
  toDay?: string
  match?: DryRunMatch
}

export function isNarrowed(filter: DryRunFilter): boolean {
  return filter.fromDay != null || filter.toDay != null || filter.match != null
}

// The filter's days as a [sinceMs, beforeMs) window in time zone `tz`.
export function signupWindow(filter: DryRunFilter, tz: string): { sinceMs?: number; beforeMs?: number } {
  return {
    sinceMs: filter.fromDay != null ? zonedDayStartMs(filter.fromDay, tz) : undefined,
    beforeMs: filter.toDay != null ? zonedDayStartMs(filter.toDay, tz, 1) : undefined,
  }
}

// Reads `from`, `to` (YYYY-MM-DD) and `match` from the query string.
export function parseDryRunFilter(query: Record<string, unknown>, localHost: string): { filter: DryRunFilter } | { error: string } {
  const filter: DryRunFilter = {}
  for (const key of ['from', 'to'] as const) {
    const raw = query[key]
    if (raw === undefined) continue
    if (typeof raw !== 'string' || !isDay(raw)) return { error: `Invalid ${key} date` }
    filter[key === 'from' ? 'fromDay' : 'toDay'] = raw
  }
  if (filter.fromDay != null && filter.toDay != null && filter.fromDay > filter.toDay) {
    return { error: 'The start date must not be after the end date' }
  }
  if (query.match !== undefined) {
    if (typeof query.match !== 'string' || query.match.length > MAX_MATCH_LENGTH) return { error: 'Invalid match' }
    const invalid = matchError(query.match, localHost)
    if (invalid) return { error: invalid }
    const match = classifyMatch(query.match, localHost)
    if (match) filter.match = match
  }
  return { filter }
}

// A dry run's `scope`, `from`, `to` and `match` query params, validated together.
export function parseDryRunTarget(query: Record<string, unknown>, localHost: string): { scope: DryRunScope; filter: DryRunFilter } | { error: string } {
  const scope = parseDryRunScope(query.scope)
  if (!scope) return { error: 'Invalid scope' }
  const parsed = parseDryRunFilter(query, localHost)
  return 'error' in parsed ? parsed : { scope, filter: parsed.filter }
}

// Mastodon account ids are snowflakes: creation ms shifted left 16 bits.
const snowflakeAt = (ms: number) => BigInt(Math.max(0, Math.floor(ms))) << 16n

// The 80 newest local accounts passing the filter. No since_id: pre-2021 sequential
// ids would fall below it, so runScan checks the start date on created_at.
export function accountsListingPath(scope: DryRunScope, opts: { match?: DryRunMatch; beforeMs?: number } = {}): string {
  const q = new URLSearchParams({ local: 'true', order: 'new', limit: '80' })
  if (scope === 'pending') q.set('pending', 'true')
  if (opts.beforeMs != null) q.set('max_id', snowflakeAt(opts.beforeMs).toString())
  if (opts.match) q.set(opts.match.kind, opts.match.value)
  return `/api/v1/admin/accounts?${q}`
}

// `path` is relative to /api (e.g. /scanner/preview), in any case, with or
// without a trailing slash, as Express routes them all the same way.
export function isScannerDryRun(method: string, path: string, query: { dry_run?: unknown }, body: unknown): boolean {
  if (method !== 'POST') return false
  const p = canonicalApiPath(path).replace(/\/$/, '')
  if (p === '/scanner/preview' || p === '/scanner/run-handles' || /^\/scanner\/run-account\/[^/]+$/.test(p)) return true
  return p === '/scanner/run' && isDryRunScanRequest(query, body)
}
