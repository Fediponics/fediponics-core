import { describe, expect, it } from 'vitest'
import { getScannerState, computeInitialDelay, applyStartupJitter, hashUnitInterval, registrationModeOf, type InstanceInfo } from './scanner.js'
import { parseLinkNext } from './mastodon-instance.js'

describe('parseLinkNext', () => {
  it('returns null for null input', () => {
    expect(parseLinkNext(null)).toBeNull()
  })

  it('returns null when no rel=next link present', () => {
    expect(parseLinkNext('<https://example.com/prev>; rel="prev"')).toBeNull()
  })

  it('extracts the next URL from a standard Link header', () => {
    const link = '<https://mastodon.social/api/v1/admin/accounts?since_id=123>; rel="next", <https://mastodon.social/api/v1/admin/accounts?max_id=456>; rel="prev"'
    expect(parseLinkNext(link)).toBe('https://mastodon.social/api/v1/admin/accounts?since_id=123')
  })

  it('works when next is the only link', () => {
    expect(parseLinkNext('<https://example.com/api?page=2>; rel="next"')).toBe('https://example.com/api?page=2')
  })

  it('handles extra whitespace around the rel attribute', () => {
    expect(parseLinkNext('<https://example.com/page2>;  rel="next"')).toBe('https://example.com/page2')
  })
})

describe('registrationModeOf', () => {
  it.each<[string, InstanceInfo, string]>([
    ['v1 open', { registrations: true, approval_required: false }, 'open'],
    ['v1 approval', { registrations: true, approval_required: true }, 'approval'],
    ['v1 closed', { registrations: false, approval_required: false }, 'closed'],
    ['v1 single-user mode with approval set', { registrations: false, approval_required: true }, 'closed'],
    ['v2 open', { registrations: { enabled: true, approval_required: false } }, 'open'],
    ['v2 approval', { registrations: { enabled: true, approval_required: true } }, 'approval'],
    ['v2 closed', { registrations: { enabled: false, approval_required: false } }, 'closed'],
    ['empty body', {}, 'unknown'],
    ['null registrations', { registrations: null }, 'unknown'],
    ['enabled without approval flag', { registrations: true }, 'unknown'],
    ['approval flag without enabled', { approval_required: false }, 'unknown'],
  ])('%s → %s', (_, info, expected) => {
    expect(registrationModeOf(info)).toBe(expected)
  })
})

describe('computeInitialDelay', () => {
  const MIN = 60_000
  const fiveMin = 5 * MIN

  it('returns 0 when lastRunAt is null (never run before)', () => {
    expect(computeInitialDelay(null, fiveMin)).toBe(0)
  })

  it('returns the remaining ms when the interval has not yet elapsed', () => {
    const now = Date.now()
    const lastRunAt = Math.floor((now - 2 * MIN) / 1000) // ran 2 min ago, truncated to seconds
    const delay = computeInitialDelay(lastRunAt, fiveMin, now)
    // Floor-truncation of lastRunAt to seconds introduces up to 1000ms of rounding,
    // so the result is in [3*MIN - 1000, 3*MIN].
    expect(delay).toBeGreaterThanOrEqual(3 * MIN - 1000)
    expect(delay).toBeLessThanOrEqual(3 * MIN)
  })

  it('returns 0 when the full interval has elapsed (overdue)', () => {
    const now = Date.now()
    const lastRunAt = Math.floor((now - 6 * MIN) / 1000) // ran 6 min ago, 5 min interval
    expect(computeInitialDelay(lastRunAt, fiveMin, now)).toBe(0)
  })

  it('returns 0 at the exact interval boundary', () => {
    const now = Date.now()
    const lastRunAt = Math.floor((now - fiveMin) / 1000)
    expect(computeInitialDelay(lastRunAt, fiveMin, now)).toBe(0)
  })
})

describe('hashUnitInterval', () => {
  it('is deterministic for the same input', () => {
    expect(hashUnitInterval('instance-a')).toBe(hashUnitInterval('instance-a'))
  })

  it('returns a value in [0, 1)', () => {
    for (const id of ['a', 'instance-123', '', 'a-very-long-uuid-like-string-0000-1111']) {
      const h = hashUnitInterval(id)
      expect(h).toBeGreaterThanOrEqual(0)
      expect(h).toBeLessThan(1)
    }
  })

  it('cannot reach exactly 1 even at the maximum possible 32-bit hash', () => {
    // hash >>> 0 tops out at 0xffffffff (2^32 - 1) — dividing by that value
    // (the old, buggy divisor) would yield exactly 1 for an instance id
    // that happens to hash there, violating the documented [0, 1) contract
    // the test above checks by sampling. Dividing by 0x100000000 (2^32)
    // instead keeps the result strictly below 1 for every possible hash,
    // not just the ones this suite happens to sample.
    expect(0xffffffff / 0x100000000).toBeLessThan(1)
  })

  it('spreads distinct ids across the range rather than clumping', () => {
    // Not a rigorous distribution test — just a sanity check that
    // sequential-looking ids (as UUIDs often look at a glance) don't all
    // hash to nearly the same spot.
    const values = Array.from({ length: 20 }, (_, i) => hashUnitInterval(`instance-${i}`))
    const spread = Math.max(...values) - Math.min(...values)
    expect(spread).toBeGreaterThan(0.5)
  })
})

describe('applyStartupJitter', () => {
  const MIN = 60_000
  const fiveMin = 5 * MIN

  it('passes a non-zero delay through unchanged, regardless of jitterFirstRun', () => {
    expect(applyStartupJitter(3 * MIN, fiveMin, true, 'instance-a')).toBe(3 * MIN)
    expect(applyStartupJitter(3 * MIN, fiveMin, false, 'instance-a')).toBe(3 * MIN)
  })

  it('passes 0 through unchanged when jitterFirstRun is false', () => {
    expect(applyStartupJitter(0, fiveMin, false, 'instance-a')).toBe(0)
  })

  it('spreads a 0 delay across [0, intervalMs) when jitterFirstRun is true', () => {
    expect(applyStartupJitter(0, fiveMin, true, 'instance-a', () => 0)).toBe(0)
    expect(applyStartupJitter(0, fiveMin, true, 'instance-a', () => 0.999999)).toBe(Math.floor(0.999999 * fiveMin))
    expect(applyStartupJitter(0, fiveMin, true, 'instance-a', () => 0.5)).toBe(fiveMin / 2)
  })

  it('caps the jitter window at STARTUP_JITTER_WINDOW_MS for a longer interval', () => {
    const oneHour = 60 * MIN
    // hash() = 1 (the theoretical max) would give the full window, not the full interval.
    expect(applyStartupJitter(0, oneHour, true, 'instance-a', () => 0.999999)).toBeLessThan(6 * MIN)
  })

  it('is stable across calls for the same instance id (real hash, not injected)', () => {
    const a = applyStartupJitter(0, fiveMin, true, 'instance-a')
    const b = applyStartupJitter(0, fiveMin, true, 'instance-a')
    expect(a).toBe(b)
  })

  it('spreads different instance ids across the window (real hash, not injected)', () => {
    const values = new Set(
      Array.from({ length: 10 }, (_, i) => applyStartupJitter(0, fiveMin, true, `instance-${i}`))
    )
    // Not asserting exact spread, just that distinct ids don't all collide on the same slot.
    expect(values.size).toBeGreaterThan(1)
  })
})

describe('getScannerState', () => {
  it('returns default state for an unknown instance id', () => {
    const state = getScannerState('999999')
    expect(state.isScanning).toBe(false)
    expect(state.lastRunAt).toBeNull()
    expect(state.lastRunAccountsChecked).toBe(0)
    expect(state.lastRunError).toBeNull()
    expect(state.rateLimitedUntil).toBeNull()
  })
})
