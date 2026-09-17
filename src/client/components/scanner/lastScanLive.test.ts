import { describe, expect, it } from 'vitest'
import { mergeLiveStatus, type LiveAdminAccount } from './lastScanLive.ts'
import type { AccountScanResult } from './types.ts'

const baseStatus = {
  suspended: false,
  silenced: false,
  disabled: false,
  approved: true,
  confirmed: true,
}

function makeRow(overrides: Partial<AccountScanResult> = {}): AccountScanResult {
  return {
    instance_id: '1',
    account_id: '100',
    scan_run_id: 1,
    username: 'alice',
    score: 42,
    raw_score: 42,
    reasons: [],
    predicted_action: 'none',
    did_action: false,
    account_status: { ...baseStatus },
    scanned_at: 0,
    scan_ip_country: null,
    invite_request: null,
    dns: null,
    ip_reputation: null,
    email_reputation: null,
    ...overrides,
  }
}

describe('mergeLiveStatus', () => {
  it('passes through unchanged when liveById is empty (best-effort fallback)', () => {
    const rows = [makeRow({ account_id: '1' }), makeRow({ account_id: '2' })]
    expect(mergeLiveStatus(rows, new Map())).toBe(rows)
  })

  it('overlays live status for matching rows', () => {
    const rows = [makeRow({ account_id: '1' })]
    const live = new Map<string, LiveAdminAccount>([
      ['1', { id: '1', suspended: true, silenced: false, disabled: false, approved: true, confirmed: true }],
    ])
    const out = mergeLiveStatus(rows, live)
    expect(out[0].account_status.suspended).toBe(true)
    expect(out[0].account_status.silenced).toBe(false)
  })

  it('leaves rows without a matching live entry untouched', () => {
    const rows = [
      makeRow({ account_id: '1', account_status: { ...baseStatus, silenced: true } }),
      makeRow({ account_id: '2' }),
    ]
    const live = new Map<string, LiveAdminAccount>([
      ['2', { id: '2', suspended: true }],
    ])
    const out = mergeLiveStatus(rows, live)
    // Row 1 keeps its stored silenced=true since no live entry covers it.
    expect(out[0].account_status.silenced).toBe(true)
    expect(out[0].account_status.suspended).toBe(false)
    // Row 2 picks up the live suspended=true.
    expect(out[1].account_status.suspended).toBe(true)
  })

  it('defaults missing approved/confirmed to true (remote accounts omit these)', () => {
    const rows = [makeRow({ account_id: '1', account_status: { ...baseStatus, approved: false } })]
    const live = new Map<string, LiveAdminAccount>([
      ['1', { id: '1' }], // no approved/confirmed in payload
    ])
    const out = mergeLiveStatus(rows, live)
    expect(out[0].account_status.approved).toBe(true)
    expect(out[0].account_status.confirmed).toBe(true)
  })

  it('coerces undefined live flags to false (not NaN/undefined)', () => {
    const rows = [makeRow({ account_id: '1' })]
    const live = new Map<string, LiveAdminAccount>([
      ['1', { id: '1' }],
    ])
    const out = mergeLiveStatus(rows, live)
    expect(out[0].account_status.suspended).toBe(false)
    expect(out[0].account_status.silenced).toBe(false)
    expect(out[0].account_status.disabled).toBe(false)
  })

  it('produces a new array (does not mutate inputs)', () => {
    const rows = [makeRow({ account_id: '1' })]
    const live = new Map<string, LiveAdminAccount>([
      ['1', { id: '1', suspended: true }],
    ])
    const out = mergeLiveStatus(rows, live)
    expect(out).not.toBe(rows)
    expect(rows[0].account_status.suspended).toBe(false)
  })
})
