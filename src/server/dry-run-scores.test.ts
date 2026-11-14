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
  it("returns each run's own score, never another run's", () => {
    const first = rememberDryRun('i1', [entry('a', 1)])
    const second = rememberDryRun('i1', [entry('a', 2)])
    expect(getDryRunScore('i1', first, 'a')?.score).toBe(1)
    expect(getDryRunScore('i1', second, 'a')?.score).toBe(2)
    expect(getDryRunScore('i2', second, 'a')).toBeNull()
    expect(getDryRunScore('i1', 'some-other-ref', 'a')).toBeNull()
  })

  it('keeps only what the action log records', () => {
    const ref = rememberDryRun('i1', [entry('a')])
    const kept = getDryRunScore('i1', ref, 'a')!
    expect(kept).not.toHaveProperty('email')
    expect(kept).not.toHaveProperty('ips')
  })

  it('expires after an hour', () => {
    vi.useFakeTimers()
    const ref = rememberDryRun('i1', [entry('a')])
    vi.advanceTimersByTime(60 * 60 * 1000 + 1)
    expect(getDryRunScore('i1', ref, 'a')).toBeNull()
  })

  it('drops expired entries on the next save, even if never read', () => {
    vi.useFakeTimers()
    const ref = rememberDryRun('i1', [entry('a')])
    vi.advanceTimersByTime(60 * 60 * 1000 + 1)
    rememberDryRun('i2', [entry('b')])
    // Back within the TTL: an entry still held would be returned.
    vi.setSystemTime(Date.now() - 2)
    expect(getDryRunScore('i1', ref, 'a')).toBeNull()
  })

  it('forgets one instance on request', () => {
    const one = rememberDryRun('i1', [entry('a')])
    const two = rememberDryRun('i2', [entry('a')])
    forgetDryRunScores('i1')
    expect(getDryRunScore('i1', one, 'a')).toBeNull()
    expect(getDryRunScore('i2', two, 'a')).not.toBeNull()
  })

  it("caps each instance separately, so one can't evict another", () => {
    const quiet = rememberDryRun('quiet', [entry('q')])
    const busy = rememberDryRun('busy', Array.from({ length: 501 }, (_, i) => entry(String(i))))
    expect(getDryRunScore('busy', busy, '0')).toBeNull()
    expect(getDryRunScore('busy', busy, '500')).not.toBeNull()
    expect(getDryRunScore('quiet', quiet, 'q')).not.toBeNull()
  })
})
