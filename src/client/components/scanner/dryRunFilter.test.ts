import { describe, expect, it } from 'vitest'
import { describeTarget, dryRunQuery, EMPTY_DRY_RUN_FILTER, filterError, isFilterActive } from './dryRunFilter.ts'

const HOST = 'example.social'

describe('dryRunQuery', () => {
  it('sends only the scope with no filter', () => {
    expect(dryRunQuery(EMPTY_DRY_RUN_FILTER)).toBe('dry_run=true&scope=recent')
  })

  it('sends days as typed for the server to read in the scanner time zone', () => {
    const q = new URLSearchParams(dryRunQuery({ scope: 'pending', match: ' spam ', from: '2026-11-01', to: '2026-11-03' }))
    expect(q.get('scope')).toBe('pending')
    expect(q.get('from')).toBe('2026-11-01')
    expect(q.get('to')).toBe('2026-11-03')
    expect(q.get('match')).toBe('spam')
  })
})

describe('describeTarget', () => {
  it.each([
    [EMPTY_DRY_RUN_FILTER, 'the 80 newest accounts inside the max-age window'],
    [{ ...EMPTY_DRY_RUN_FILTER, scope: 'pending' as const }, 'up to 80 accounts awaiting approval, of any age'],
    [{ ...EMPTY_DRY_RUN_FILTER, scope: 'unconfirmed' as const, match: 'spam', from: '2026-11-01' },
      'unconfirmed accounts among the 80 newest with a username starting with “spam” that signed up on or after 2026-11-01, of any age'],
    [{ ...EMPTY_DRY_RUN_FILTER, match: '203.0.113.0/24' }, 'the 80 newest accounts with an IP in 203.0.113.0/24, of any age'],
  ])('describes %j', (filter, expected) => {
    expect(describeTarget(filter, HOST)).toBe(expected)
  })

  it('ignores a match that names nothing', () => {
    expect(describeTarget({ ...EMPTY_DRY_RUN_FILTER, match: '@' }, HOST)).toBe('the 80 newest accounts inside the max-age window')
    expect(isFilterActive({ ...EMPTY_DRY_RUN_FILTER, match: '@' }, HOST)).toBe(false)
  })
})

describe('filterError', () => {
  it('flags a backwards date range and a malformed IP', () => {
    expect(filterError({ ...EMPTY_DRY_RUN_FILTER, from: '2026-05-10', to: '2026-05-01' }, HOST)).toBe('The start date is after the end date.')
    expect(filterError({ ...EMPTY_DRY_RUN_FILTER, match: '10.0.0.0/33' }, HOST)).toBe('Not a valid IP address or CIDR range')
    expect(filterError({ ...EMPTY_DRY_RUN_FILTER, from: '2026-05-01', to: '2026-05-01' }, HOST)).toBeNull()
  })
})
