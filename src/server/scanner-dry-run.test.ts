import { describe, expect, it } from 'vitest'
import { accountsListingPath, parseDryRunTarget, signupWindow } from './scanner-dry-run.js'

const HOST = 'example.social'

const listingParams = (path: string) => new URL(path, 'https://example.social').searchParams

describe('parseDryRunTarget', () => {
  it('defaults to the newest accounts with no filter', () => {
    expect(parseDryRunTarget({}, HOST)).toEqual({ scope: 'recent', filter: {} })
  })

  it('reads days and a classified match', () => {
    expect(parseDryRunTarget({ scope: 'pending', from: '2026-11-01', to: '2026-11-01', match: '10.0.0.0/8' }, HOST)).toEqual({
      scope: 'pending',
      filter: { fromDay: '2026-11-01', toDay: '2026-11-01', match: { kind: 'ip', value: '10.0.0.0/8' } },
    })
  })

  it('treats a blank match as no match', () => {
    expect(parseDryRunTarget({ match: '  ' }, HOST)).toEqual({ scope: 'recent', filter: {} })
  })

  it.each([
    [{ scope: 'everyone' }, 'Invalid scope'],
    [{ from: 'yesterday' }, 'Invalid from date'],
    [{ to: '2026-02-30' }, 'Invalid to date'],
    [{ from: '2026-11-02', to: '2026-11-01' }, 'The start date must not be after the end date'],
    [{ match: ['a', 'b'] }, 'Invalid match'],
    [{ match: 'x'.repeat(201) }, 'Invalid match'],
    [{ match: '300.1.1.1' }, 'Not a valid IP address or CIDR range'],
    [{ match: '@spammer@other.example' }, 'Only accounts on this instance can be searched. Drop the @other.example part to search local usernames.'],
  ])('rejects %j', (query, error) => {
    expect(parseDryRunTarget(query, HOST)).toEqual({ error })
  })
})

describe('signupWindow', () => {
  it('reads inclusive days in the scanner time zone', () => {
    expect(signupWindow({ fromDay: '2026-11-01', toDay: '2026-11-01' }, 'Europe/Berlin')).toEqual({
      sinceMs: Date.parse('2026-10-31T23:00:00Z'),
      beforeMs: Date.parse('2026-11-01T23:00:00Z'),
    })
  })

  it('leaves an open end unbounded', () => {
    expect(signupWindow({ toDay: '2026-11-01' }, 'UTC')).toEqual({ sinceMs: undefined, beforeMs: Date.parse('2026-11-02T00:00:00Z') })
  })
})

describe('accountsListingPath', () => {
  it('is the plain newest-80 listing without a scope or filter', () => {
    expect(accountsListingPath('recent')).toBe('/api/v1/admin/accounts?local=true&order=new&limit=80')
  })

  it('bounds only the end of a date range by snowflake id', () => {
    const beforeMs = Date.parse('2026-11-02T00:00:00Z')
    const q = listingParams(accountsListingPath('recent', { beforeMs }))
    expect(BigInt(q.get('max_id')!)).toBe(BigInt(beforeMs) << 16n)
    expect(q.has('since_id')).toBe(false)
  })

  it.each([
    [{ kind: 'ip', value: '203.0.113.0/24' }, 'ip'],
    [{ kind: 'email', value: 'spam@' }, 'email'],
    [{ kind: 'username', value: 'spam' }, 'username'],
  ] as const)('passes a %j match as the %s filter', (match, param) => {
    expect(listingParams(accountsListingPath('pending', { match })).get(param)).toBe(match.value)
  })
})
