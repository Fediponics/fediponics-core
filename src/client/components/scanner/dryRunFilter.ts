import { classifyMatch, matchError, type DryRunMatch, type DryRunScope } from '../../../shared/dry-run-filter.ts'

// Which accounts the advanced dry run picks: a filtered listing, or typed handles.
export type DryRunMode = 'filters' | 'handles'

// As typed; `from`/`to` are inclusive days in the scanner's time zone.
export interface DryRunFilterInput {
  scope: DryRunScope
  match: string
  from: string
  to: string
}

export const EMPTY_DRY_RUN_FILTER: DryRunFilterInput = { scope: 'recent', match: '', from: '', to: '' }

// True when the dates or match lift the max-age limit, as the server decides it.
function liftsMaxAge(f: DryRunFilterInput, host: string): boolean {
  return classifyMatch(f.match, host) != null || f.from !== '' || f.to !== ''
}

export function isFilterActive(f: DryRunFilterInput, host: string): boolean {
  return f.scope !== 'recent' || liftsMaxAge(f, host)
}

// What would make the server reject this filter, so the button can refuse first.
export function filterError(f: DryRunFilterInput, host: string): string | null {
  if (f.from && f.to && f.from > f.to) return 'The start date is after the end date.'
  return matchError(f.match, host)
}

// Days go as typed; the server reads them in the scanner's time zone.
export function dryRunQuery(f: DryRunFilterInput): string {
  const q = new URLSearchParams({ dry_run: 'true', scope: f.scope })
  if (f.from) q.set('from', f.from)
  if (f.to) q.set('to', f.to)
  if (f.match.trim()) q.set('match', f.match.trim())
  return q.toString()
}

const SCOPE_TARGET: Record<DryRunScope, string> = {
  recent: 'the 80 newest accounts',
  pending: 'up to 80 accounts awaiting approval',
  unconfirmed: 'unconfirmed accounts among the 80 newest',
  // Suspended accounts drop out of the admin listing, so only silences and freezes show.
  flagged: 'accounts the scanner has silenced or frozen before (suspended ones can’t be re-scored), among the 80 newest',
}

const MATCH_TARGET: Record<DryRunMatch['kind'], (v: string) => string> = {
  ip: (v) => `with an IP in ${v}`,
  email: (v) => `with an email starting with “${v}”`,
  username: (v) => `with a username starting with “${v}”`,
}

// Plain-English account set for the dry run button's caption.
export function describeTarget(f: DryRunFilterInput, host: string): string {
  const parts = [SCOPE_TARGET[f.scope]]
  const match = classifyMatch(f.match, host)
  if (match) parts.push(MATCH_TARGET[match.kind](match.value))
  if (f.from && f.to) parts.push(`that signed up ${f.from} to ${f.to}`)
  else if (f.from) parts.push(`that signed up on or after ${f.from}`)
  else if (f.to) parts.push(`that signed up on or before ${f.to}`)
  const anyAge = parts.length > 1 || f.scope === 'pending'
  return `${parts.join(' ')}${anyAge ? ', of any age' : ' inside the max-age window'}`
}
