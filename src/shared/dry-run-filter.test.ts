import { describe, expect, it } from 'vitest'
import { classifyMatch, instanceHost, isDay, matchError, zonedDayStartMs } from './dry-run-filter.ts'

const HOST = 'example.social'

describe('classifyMatch', () => {
  it.each([
    ['203.0.113.7', { kind: 'ip', value: '203.0.113.7' }],
    ['203.0.113.0/24', { kind: 'ip', value: '203.0.113.0/24' }],
    ['2001:db8::/32', { kind: 'ip', value: '2001:db8::/32' }],
    ['spam@mail.example', { kind: 'email', value: 'spam@mail.example' }],
    ['spambot', { kind: 'username', value: 'spambot' }],
    ['@alice', { kind: 'username', value: 'alice' }],
    ['@alice@example.social', { kind: 'username', value: 'alice' }],
    ['@alice@EXAMPLE.social', { kind: 'username', value: 'alice' }],
    ['  bob  ', { kind: 'username', value: 'bob' }],
  ])('reads %j as %j', (raw, expected) => {
    expect(classifyMatch(raw, HOST)).toEqual(expected)
  })

  it.each(['', '   ', '@'])('ignores %j', (raw) => {
    expect(classifyMatch(raw, HOST)).toBeNull()
  })
})

describe('matchError', () => {
  it.each(['300.1.1.1', '10.0.0.0/33', '10.0.0', '2001:db8::/129', '1:2:3:4:5:6:7:8:9', ':', '10.0.0.0/'])('rejects %j', (raw) => {
    expect(matchError(raw, HOST)).toBe('Not a valid IP address or CIDR range')
    expect(classifyMatch(raw, HOST)).toBeNull()
  })

  it.each(['', 'alice', 'alice@example.social', '10.0.0.0/8', '::1', '2001:db8::/32', '::ffff:203.0.113.5', '64:ff9b::192.0.2.33/120'])('accepts %j', (raw) => {
    expect(matchError(raw, HOST)).toBeNull()
  })

  it.each(['::ffff:203.0.113.999', '1:2:3:4:5:6:7:1.2.3.4'])('rejects a bad IPv4 tail in %j', (raw) => {
    expect(matchError(raw, HOST)).not.toBeNull()
  })

  it('refuses a handle on another server rather than searching its local part', () => {
    expect(matchError('@spammer@other.example', HOST)).toBe(
      'Only accounts on this instance can be searched. Drop the @other.example part to search local usernames.')
    expect(classifyMatch('@spammer@other.example', HOST)).toBeNull()
  })
})

describe('instanceHost', () => {
  it.each([['https://example.social', 'example.social'], ['https://example.social:8443/', 'example.social:8443'], ['not a url', '']])('%s → %j', (url, host) => {
    expect(instanceHost(url)).toBe(host)
  })
})

describe('isDay', () => {
  it.each([['2026-11-01', true], ['2024-02-29', true], ['2026-02-29', false], ['2026-13-01', false], ['2026-1-1', false]])('%s → %s', (s, ok) => {
    expect(isDay(s)).toBe(ok)
  })
})

describe('zonedDayStartMs', () => {
  it.each([
    ['2026-11-01', 'UTC', 0, '2026-11-01T00:00:00.000Z'],
    ['2026-11-01', 'America/Los_Angeles', 0, '2026-11-01T07:00:00.000Z'],
    // The day after US DST ends (Nov 1, 2026) starts at UTC-8.
    ['2026-11-01', 'America/Los_Angeles', 1, '2026-11-02T08:00:00.000Z'],
    ['2026-03-29', 'Europe/Berlin', 0, '2026-03-28T23:00:00.000Z'],
    ['2026-03-29', 'Europe/Berlin', 1, '2026-03-29T22:00:00.000Z'],
  ])('%s in %s (+%d days)', (day, tz, offset, iso) => {
    expect(new Date(zonedDayStartMs(day, tz, offset)).toISOString()).toBe(iso)
  })
})
