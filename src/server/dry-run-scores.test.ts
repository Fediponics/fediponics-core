import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetDryRunScores, getDryRunScore, rememberDryRun } from './dry-run-scores.js'
import type { DryRunEntry } from './scanner-types.js'

const entry = (account_id: string, score = 1) =>
  ({ account_id, score, reasons: [], email: 'a@b.example', ips: [{ ip: '192.0.2.1', used_at: '' }] }) as unknown as DryRunEntry

afterEach(() => {
  forgetDryRunScores()
  vi.useRealTimers()
})

describe('dry-run scores', () => {
  it('keeps the latest score per instance and account', () => {
    rememberDryRun('i1', [entry('a', 1)])
    rememberDryRun('i1', [entry('a', 2)])
    expect(getDryRunScore('i1', 'a')?.score).toBe(2)
    expect(getDryRunScore('i2', 'a')).toBeNull()
  })

  it('keeps only what the action log records', () => {
    rememberDryRun('i1', [entry('a')])
    const kept = getDryRunScore('i1', 'a')!
    expect(kept).not.toHaveProperty('email')
    expect(kept).not.toHaveProperty('ips')
  })

  it('expires after an hour', () => {
    vi.useFakeTimers()
    rememberDryRun('i1', [entry('a')])
    vi.advanceTimersByTime(60 * 60 * 1000 + 1)
    expect(getDryRunScore('i1', 'a')).toBeNull()
  })

  it('drops expired entries on the next save, even if never read', () => {
    vi.useFakeTimers()
    rememberDryRun('i1', [entry('a')])
    vi.advanceTimersByTime(60 * 60 * 1000 + 1)
    rememberDryRun('i2', [entry('b')])
    // Back within the TTL: an entry still held would be returned.
    vi.setSystemTime(Date.now() - 2)
    expect(getDryRunScore('i1', 'a')).toBeNull()
  })

  it('forgets one instance on request', () => {
    rememberDryRun('i1', [entry('a')])
    rememberDryRun('i2', [entry('a')])
    forgetDryRunScores('i1')
    expect(getDryRunScore('i1', 'a')).toBeNull()
    expect(getDryRunScore('i2', 'a')).not.toBeNull()
  })

  it("caps each instance separately, so one can't evict another", () => {
    rememberDryRun('quiet', [entry('q')])
    rememberDryRun('busy', Array.from({ length: 501 }, (_, i) => entry(String(i))))
    expect(getDryRunScore('busy', '0')).toBeNull()
    expect(getDryRunScore('busy', '500')).not.toBeNull()
    expect(getDryRunScore('quiet', 'q')).not.toBeNull()
  })
})
