import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ScannerConfig } from './db/scanner-config.js'
import type { ScoreResult } from './scanner-types.js'
import type { AdminAccount } from './scanner-run-helpers.js'

vi.mock('./scanner-scoring.js', () => ({ scoreAccount: vi.fn() }))
vi.mock('./db/index.js', () => ({
  recordScannerAction: vi.fn(),
  getActionedAccountIds: vi.fn().mockReturnValue(new Set()),
  deleteSignupQueueEntriesForAccount: vi.fn(),
}))
vi.mock('./scanner-mastodon.js', () => ({
  mastodonRequest: vi.fn(),
  mastodonFetch: vi.fn(),
  RateLimitError: class RateLimitError extends Error {},
  isOutsideScopesError: vi.fn().mockReturnValue(false),
  isDuplicateEmailError: vi.fn().mockReturnValue(false),
  isRecordNotFoundError: vi.fn().mockReturnValue(false),
  isNotPermittedError: vi.fn().mockReturnValue(false),
  isAccountWithoutUserError: vi.fn().mockReturnValue(false),
  isServerError: vi.fn().mockReturnValue(false),
}))

import {
  reversalActionToRecord, mapWithConcurrency, scoreAccountForPreview,
  decideAction, skipForAssignedRole, buildActionMessage, buildPreviewEntry,
  applyAccountAction, resolveActionedInviterIds, combineScore, actionedWithoutHook,
  approveHoldsFor, approveHeldReason, restrictedWhilePending, frozenByModerator, statusAfterAction,
  APPROVE_SKIPPED_REASON, APPROVE_RESTRICTED_REASON,
} from './scanner-run-helpers.js'
import { failedScoreBatch } from './scanner-hooks.js'
import { scoreAccount } from './scanner-scoring.js'
import { recordScannerAction, getActionedAccountIds, deleteSignupQueueEntriesForAccount } from './db/index.js'
import { mastodonRequest, mastodonFetch, RateLimitError, isOutsideScopesError, isDuplicateEmailError, isRecordNotFoundError, isNotPermittedError, isAccountWithoutUserError, isServerError } from './scanner-mastodon.js'

describe('mapWithConcurrency', () => {
  it('returns results in input order', async () => {
    const items = [50, 10, 30, 0, 20]
    const results = await mapWithConcurrency(items, 2, async (ms) => {
      await new Promise((r) => setTimeout(r, ms))
      return ms * 2
    })
    expect(results).toEqual([100, 20, 60, 0, 40])
  })

  it('never runs more than `limit` tasks at once', async () => {
    let inFlight = 0
    let maxInFlight = 0
    await mapWithConcurrency(Array.from({ length: 20 }, (_, i) => i), 3, async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
    })
    expect(maxInFlight).toBeLessThanOrEqual(3)
  })

  it('propagates the first rejection and stops starting new tasks', async () => {
    const started: number[] = []
    await expect(
      mapWithConcurrency([1, 2, 3, 4, 5, 6, 7, 8], 2, async (n) => {
        started.push(n)
        await new Promise((r) => setTimeout(r, 5))
        if (n === 2) throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    // The two initial tasks plus at most a couple started before the failure
    // flag was set — but not the whole list.
    expect(started.length).toBeLessThan(8)
  })

  it('handles an empty input', async () => {
    expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([])
  })
})

describe('reversalActionToRecord', () => {
  it('records unsuspended when the scanner suspension is still the latest log entry', () => {
    expect(reversalActionToRecord('suspended', 'suspended')).toBe('unsuspended')
  })

  it('records unsilenced when the scanner silence is still the latest log entry', () => {
    expect(reversalActionToRecord('silenced', 'silenced')).toBe('unsilenced')
  })

  it('records unfrozen when the scanner freeze is still the latest log entry', () => {
    expect(reversalActionToRecord('frozen', 'frozen')).toBe('unfrozen')
  })

  it('returns null when the reversal was already recorded', () => {
    expect(reversalActionToRecord('suspended', 'unsuspended')).toBeNull()
    expect(reversalActionToRecord('silenced', 'unsilenced')).toBeNull()
    expect(reversalActionToRecord('frozen', 'unfrozen')).toBeNull()
  })

  // Regression: suspended → unsuspended (recorded) → manually silenced.
  // The old guard compared only the reversal action, re-recording
  // 'unsuspended' whenever the latest row was anything else, alternating
  // spurious rows on every scan.
  it('returns null when a newer manual action was logged after the reversal (no ping-pong)', () => {
    expect(reversalActionToRecord('suspended', 'silenced')).toBeNull()
    expect(reversalActionToRecord('suspended', 'frozen')).toBeNull()
    expect(reversalActionToRecord('silenced', 'suspended')).toBeNull()
  })

  // A manual re-silence captured by state detection, later reversed again by
  // the admin: the latest row matches prevAction, so the fresh reinstatement
  // is recorded even though the latest row came from state detection.
  it('records the reversal when the latest matching row was written by state detection', () => {
    expect(reversalActionToRecord('silenced', 'silenced')).toBe('unsilenced')
  })

  it('returns null when no action has ever been logged for the account', () => {
    expect(reversalActionToRecord('suspended', undefined)).toBeNull()
  })
})

const cleanAccount = { suspended: false, silenced: false, disabled: false, approved: true }
const pendingAccount = { ...cleanAccount, approved: false }

function cfg(overrides: Partial<ScannerConfig> = {}): ScannerConfig {
  return {
    silence_enabled: true, silence_threshold: 50,
    freeze_enabled: true, freeze_threshold: 75,
    suspend_enabled: true, suspend_threshold: 90,
    reject_enabled: false, reject_threshold: 85,
    approve_enabled: false, approve_threshold: 10,
    silence_action_message: null, freeze_action_message: null, suspend_action_message: null,
    ...overrides,
  } as unknown as ScannerConfig
}

describe('actionedWithoutHook', () => {
  it('is true when the base score alone reaches a threshold', () => {
    expect(actionedWithoutHook(50, cfg(), cleanAccount)).toBe(true)
  })

  it('is false when only the hook contribution would have crossed it', () => {
    expect(actionedWithoutHook(45, cfg(), cleanAccount)).toBe(false)
  })

  it('is false for an approve, which is not an action against the account', () => {
    expect(actionedWithoutHook(5, cfg({ approve_enabled: true }), pendingAccount)).toBe(false)
  })

  it('is false when the only reachable action is already applied', () => {
    expect(actionedWithoutHook(60, cfg(), { ...cleanAccount, silenced: true })).toBe(false)
  })
})

describe('combineScore', () => {
  it('passes the base raw_score through unchanged when there is no contribution', () => {
    expect(combineScore(40, null)).toEqual({ score: 40, raw_score: 40 })
    expect(combineScore(40, undefined)).toEqual({ score: 40, raw_score: 40 })
  })

  it('adds the contribution to the base before capping', () => {
    expect(combineScore(40, { score: 20, reasons: [], signals: [] })).toEqual({ score: 60, raw_score: 60 })
  })

  it('caps score at 100 even when base + contribution exceeds it, while raw_score stays uncapped', () => {
    // This is the scenario the scanner.ts / scoreAccountForPreview combine step
    // must get right: a base score that's already at (or over) 100 on its own,
    // plus a cross-instance bonus on top, must not produce a score above 100.
    expect(combineScore(130, { score: 50, reasons: [], signals: [] })).toEqual({ score: 100, raw_score: 180 })
  })

  it('caps score at 100 when the base alone already exceeds it and there is no contribution', () => {
    expect(combineScore(130, null)).toEqual({ score: 100, raw_score: 130 })
  })

  it('floors the combined raw_score at 0 for a large negative contribution', () => {
    expect(combineScore(10, { score: -50, reasons: [], signals: [] })).toEqual({ score: 0, raw_score: 0 })
  })
})

describe('decideAction', () => {
  it('returns none when score is below all thresholds', () => {
    expect(decideAction(30, cfg(), cleanAccount)).toBe('none')
  })

  it('returns silenced when score meets silence threshold', () => {
    expect(decideAction(50, cfg(), cleanAccount)).toBe('silenced')
  })

  it('returns frozen when score meets freeze threshold', () => {
    expect(decideAction(75, cfg(), cleanAccount)).toBe('frozen')
  })

  it('returns suspended when score meets suspend threshold', () => {
    expect(decideAction(90, cfg(), cleanAccount)).toBe('suspended')
  })

  it('skips silencing an already-silenced account', () => {
    expect(decideAction(65, cfg(), { ...cleanAccount, silenced: true })).toBe('none')
  })

  it('skips freezing an already-disabled account', () => {
    expect(decideAction(80, cfg(), { ...cleanAccount, disabled: true })).toBe('none')
  })

  it('skips suspending an already-suspended account', () => {
    expect(decideAction(95, cfg({ freeze_enabled: false, silence_enabled: false }), { ...cleanAccount, suspended: true })).toBe('none')
  })

  it('returns none when all actions are disabled', () => {
    expect(decideAction(99, cfg({ silence_enabled: false, freeze_enabled: false, suspend_enabled: false }), cleanAccount)).toBe('none')
  })

  describe('with reject on', () => {
    const rejectOn = cfg({ reject_enabled: true })

    it('rejects a pending account at or above the reject threshold', () => {
      expect(decideAction(85, rejectOn, pendingAccount)).toBe('rejected')
      expect(decideAction(99, rejectOn, pendingAccount)).toBe('rejected')
    })

    it('leaves a pending account below it for a moderator, not silencing or freezing it', () => {
      expect(decideAction(99, rejectOn, { ...pendingAccount, suspended: true })).toBe('none')
      expect(decideAction(60, rejectOn, pendingAccount)).toBe('none')
      expect(decideAction(80, rejectOn, pendingAccount)).toBe('none')
    })

    it('rejects even when every other action is off', () => {
      expect(decideAction(90, cfg({ reject_enabled: true, silence_enabled: false, freeze_enabled: false, suspend_enabled: false }), pendingAccount)).toBe('rejected')
    })

    it('never rejects an approved account; it gets the ladder', () => {
      expect(decideAction(87, rejectOn, cleanAccount)).toBe('frozen')
      expect(decideAction(95, rejectOn, cleanAccount)).toBe('suspended')
    })
  })

  describe('with approve on', () => {
    const approveOn = cfg({ approve_enabled: true, approve_threshold: 10 })

    it('approves a pending account at or below the approve threshold', () => {
      expect(decideAction(0, approveOn, pendingAccount)).toBe('approved')
      expect(decideAction(10, approveOn, pendingAccount)).toBe('approved')
    })

    it('leaves a pending account above it for a moderator, never silencing it', () => {
      expect(decideAction(11, approveOn, pendingAccount)).toBe('none')
      expect(decideAction(95, approveOn, pendingAccount)).toBe('none')
    })

    it('never approves when a lookup failed', () => {
      expect(decideAction(5, approveOn, pendingAccount, { lookupsFailed: true })).toBe('none')
    })

    it('counts a failed shared-signals lookup as a failed lookup', () => {
      expect(approveHoldsFor('1', undefined, failedScoreBatch([{ id: '1' }])).lookupsFailed).toBe(true)
      expect(approveHoldsFor('1', undefined, new Map()).lookupsFailed).toBe(false)
      expect(approveHoldsFor('1', ['IPQS down'], null).lookupsFailed).toBe(true)
      const oneUnsent = Object.assign(new Map(), { unscored: new Set(['2']) })
      expect(approveHoldsFor('2', undefined, oneUnsent).lookupsFailed).toBe(true)
      expect(approveHoldsFor('1', undefined, oneUnsent).lookupsFailed).toBe(false)
    })

    it('never approves an account restricted while pending, and says why', () => {
      expect(decideAction(5, approveOn, pendingAccount, { restricted: true })).toBe('none')
      expect(approveHeldReason(5, approveOn, pendingAccount, { restricted: true, lookupsFailed: true })).toBe(APPROVE_RESTRICTED_REASON)
      expect(approveHeldReason(5, approveOn, pendingAccount, { lookupsFailed: true })).toBe(APPROVE_SKIPPED_REASON)
      expect(approveHeldReason(50, approveOn, pendingAccount, { lookupsFailed: true })).toBeNull()
    })

    it('never touches an approved account', () => {
      expect(decideAction(5, approveOn, cleanAccount)).toBe('none')
      expect(decideAction(60, approveOn, cleanAccount)).toBe('silenced')
    })

    it('splits pending accounts three ways alongside reject', () => {
      const both = cfg({ approve_enabled: true, approve_threshold: 10, reject_enabled: true })
      expect(decideAction(5, both, pendingAccount)).toBe('approved')
      expect(decideAction(50, both, pendingAccount)).toBe('none')
      expect(decideAction(90, both, pendingAccount)).toBe('rejected')
    })
  })

  describe('frozenByModerator / restrictedWhilePending', () => {
    const pending = { silenced: false, disabled: false, approved: false, confirmed: true }
    // What Mastodon creates when it postpones confirmation emails.
    const postponed = { ...pending, disabled: true, confirmed: false }

    it('counts a limit, and a freeze on a confirmed or approved account', () => {
      expect(restrictedWhilePending({ ...pending, silenced: true })).toBe(true)
      expect(restrictedWhilePending({ ...pending, disabled: true })).toBe(true)
      expect(frozenByModerator({ ...pending, disabled: true, approved: true, confirmed: false })).toBe(true)
      expect(restrictedWhilePending(pending)).toBe(false)
    })

    it("doesn't count an unconfirmed account disabled from sign-up (postponed confirmation emails)", () => {
      expect(restrictedWhilePending(postponed)).toBe(false)
      expect(restrictedWhilePending(postponed, { previousStatus: { disabled: true } })).toBe(false)
      expect(frozenByModerator(postponed)).toBe(false)
    })

    it('counts an unconfirmed one once its freeze is logged or seen arriving', () => {
      expect(restrictedWhilePending(postponed, { latestLogged: 'frozen' })).toBe(true)
      expect(restrictedWhilePending(postponed, { previousStatus: { disabled: false } })).toBe(true)
    })
  })

  it('stores an approved account as approved and re-enabled, only once the approve landed', () => {
    const before = { suspended: false, silenced: false, disabled: true, approved: false, confirmed: true }
    expect(statusAfterAction(before, 'approved', true)).toMatchObject({ approved: true, disabled: false })
    expect(statusAfterAction(before, 'approved', false)).toBe(before)
    expect(statusAfterAction(before, 'rejected', true)).toBe(before)
  })

  it('with reject off, a pending account still gets the ladder', () => {
    expect(decideAction(60, cfg(), pendingAccount)).toBe('silenced')
    expect(decideAction(95, cfg(), pendingAccount)).toBe('suspended')
  })
})

describe('skipForAssignedRole', () => {
  it('skips the action and explains why for an account with an assigned role', () => {
    const reasons: string[] = []
    expect(skipForAssignedRole('suspended', { role: { id: '3', name: 'Moderator' } }, reasons)).toBe('none')
    expect(reasons).toEqual(['Action skipped — account holds the "Moderator" role on this instance'])
  })

  it('falls back to a generic label for an unnamed role', () => {
    const reasons: string[] = []
    expect(skipForAssignedRole('silenced', { role: { id: '7', name: '' } }, reasons)).toBe('none')
    expect(reasons).toEqual(['Action skipped — account holds an assigned role on this instance'])
  })

  it('keeps the action for the built-in everyone role, a null role, or no role field', () => {
    const reasons: string[] = []
    expect(skipForAssignedRole('suspended', { role: { id: '-99', name: '' } }, reasons)).toBe('suspended')
    expect(skipForAssignedRole('frozen', { role: null }, reasons)).toBe('frozen')
    expect(skipForAssignedRole('silenced', {}, reasons)).toBe('silenced')
    expect(reasons).toEqual([])
  })

  it('adds no reason when no action was going to fire', () => {
    const reasons: string[] = []
    expect(skipForAssignedRole('none', { role: { id: '3', name: 'Moderator' } }, reasons)).toBe('none')
    expect(reasons).toEqual([])
  })
})

describe('buildActionMessage', () => {
  it('returns the default silence message when no override is set', () => {
    const msg = buildActionMessage('silenced', cfg(), { username: 'alice' })
    expect(msg).toContain('silence')
  })

  it('returns the default suspend message when no override is set', () => {
    const msg = buildActionMessage('suspended', cfg(), { username: 'alice' })
    expect(msg).toContain('suspension')
  })

  it('returns the default freeze message when no override is set', () => {
    const msg = buildActionMessage('frozen', cfg(), { username: 'alice' })
    expect(msg).toContain('freeze')
  })

  it('uses a custom silence override', () => {
    expect(buildActionMessage('silenced', cfg({ silence_action_message: 'Custom silence' }), { username: 'alice' })).toBe('Custom silence')
  })

  it('uses a custom freeze override', () => {
    expect(buildActionMessage('frozen', cfg({ freeze_action_message: 'Custom freeze' }), { username: 'alice' })).toBe('Custom freeze')
  })

  it('uses a custom suspend override', () => {
    expect(buildActionMessage('suspended', cfg({ suspend_action_message: 'Custom suspend' }), { username: 'alice' })).toBe('Custom suspend')
  })

  it('interpolates {{username}} in a custom message', () => {
    expect(buildActionMessage('silenced', cfg({ silence_action_message: 'Hi {{username}}!' }), { username: 'bob' })).toBe('Hi bob!')
  })
})

describe('buildPreviewEntry', () => {
  const now = new Date().toISOString()
  const account: AdminAccount = {
    id: '42', username: 'eve', domain: 'example.com', email: 'eve@example.com',
    created_at: now, ip: '10.0.0.1', ips: [{ ip: '10.0.0.1', used_at: now }],
    confirmed: true, suspended: false, silenced: false, disabled: false, approved: true,
    invite_request: 'join pls', invited_by_account: null,
    account: {
      display_name: 'Eve', note: 'Just a test', avatar: 'https://av.example.com', header: 'https://hd.example.com',
      bot: false, fields: [], followers_count: 2, following_count: 3, statuses_count: 1,
      created_at: now, last_status_at: null,
    },
  }
  const status = { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true }

  it('maps account fields through to the entry', () => {
    const entry = buildPreviewEntry(account, 55, 60, ['reason'], 'silenced', status)
    expect(entry.account_id).toBe('42')
    expect(entry.username).toBe('eve')
    expect(entry.email).toBe('eve@example.com')
    expect(entry.score).toBe(55)
    expect(entry.raw_score).toBe(60)
    expect(entry.reasons).toEqual(['reason'])
    expect(entry.predicted_action).toBe('silenced')
    expect(entry.domain).toBe('example.com')
    expect(entry.bio).toBe('Just a test')
    expect(entry.ip_country_code).toBeNull()
    expect(entry.dns).toBeNull()
  })

  it('passes optional ipCountryCode and dns through', () => {
    const dns = { domain: 'example.com', hasMx: true, delegatesToDisposable: false, records: [], spf: 'strict' as const, dmarc: 'strict' as const, rdap: null }
    const entry = buildPreviewEntry(account, 0, 0, [], 'none', status, 'US', dns)
    expect(entry.ip_country_code).toBe('US')
    expect(entry.dns).toBe(dns)
  })
})

describe('scoreAccountForPreview', () => {
  function makeAccount(overrides: Partial<AdminAccount> = {}): AdminAccount {
    return {
      id: '123',
      username: 'testuser',
      domain: null,
      email: 'test@example.com',
      created_at: new Date().toISOString(),
      ip: '1.2.3.4',
      ips: [],
      confirmed: true,
      suspended: false,
      silenced: false,
      disabled: false,
      approved: true,
      invite_request: null,
      invited_by_account: null,
      account: {
        display_name: 'Test User',
        note: '',
        avatar: '',
        header: '',
        bot: false,
        fields: [],
        followers_count: 0,
        following_count: 0,
        statuses_count: 0,
        created_at: new Date().toISOString(),
        last_status_at: null,
      },
      ...overrides,
    }
  }

  // Only the fields scoreAccountForPreview/decideAction actually read — scoreAccount
  // itself is mocked, so the rest of ScannerConfig's ~60 fields don't matter here.
  const config = {
    timezone: null,
    silence_threshold: 50, silence_enabled: true,
    freeze_threshold: 70, freeze_enabled: true,
    suspend_threshold: 90, suspend_enabled: true,
  } as ScannerConfig

  function makeScoreResult(overrides: Partial<ScoreResult> = {}): ScoreResult {
    // scoreAccountForPreview reads net_score (the unfloored total) as the base
    // it combines with any cross-instance contribution, so default raw_score and
    // net_score to match an overridden score unless a test overrides them.
    const score = overrides.score ?? 10
    const raw_score = overrides.raw_score ?? score
    return {
      score,
      raw_score,
      net_score: raw_score,
      reasons: [],
      signals: [],
      ipqs_api_calls: 0,
      ipqs_cache_hits: 0,
      ip_country_code: null,
      dns: null,
      ip_reputation: null,
      email_reputation: null,
      ...overrides,
    }
  }

  const baseParams = {
    instanceLanguage: 'en',
    instanceUrl: 'https://test.social',
    accessToken: 'token',
    config,
    scoringOptions: {},
    seenIps: new Map<string, number>(),
    seenDisplayNames: new Map<string, number>(),
    inviteBatch: { registrationMode: 'unknown' as const, exact: new Map(), skeleton: new Map() },
    crossInstanceContrib: null,
  }

  it('builds a preview entry from scoreAccount\'s result when there is no cross-instance contribution', async () => {
    vi.mocked(scoreAccount).mockResolvedValueOnce(makeScoreResult({ score: 40, reasons: ['some reason'] }))
    const account = makeAccount()

    const result = await scoreAccountForPreview({ ...baseParams, account })

    expect(result.previewEntry.score).toBe(40)
    expect(result.previewEntry.reasons).toEqual(['some reason'])
    expect(result.previewEntry.predicted_action).toBe('none') // below silence_threshold (50)
    expect(result.previewEntry.account_id).toBe('123')
  })

  it('predicts no action for an account holding an assigned role', async () => {
    vi.mocked(scoreAccount).mockResolvedValueOnce(makeScoreResult({ score: 95, reasons: ['bad'] }))
    const account = makeAccount({ role: { id: '3', name: 'Moderator' } })

    const result = await scoreAccountForPreview({ ...baseParams, account })

    expect(result.previewEntry.predicted_action).toBe('none')
    expect(result.previewEntry.reasons).toEqual(['bad', 'Action skipped — account holds the "Moderator" role on this instance'])
  })

  it('adds the cross-instance contribution score and appends its reasons', async () => {
    vi.mocked(scoreAccount).mockResolvedValueOnce(makeScoreResult({ score: 40, reasons: ['local reason'] }))
    const account = makeAccount()
    const crossInstanceContrib = new Map([['123', { score: 20, reasons: ['seen on another instance'], signals: [] }]])

    const result = await scoreAccountForPreview({ ...baseParams, account, crossInstanceContrib })

    // 40 (local) + 20 (contribution) = 60 -> crosses the silence threshold (50)
    expect(result.previewEntry.score).toBe(60)
    expect(result.previewEntry.reasons).toEqual(['local reason', 'seen on another instance'])
    expect(result.previewEntry.predicted_action).toBe('silenced')
  })

  it('caps the score at 100 when base raw_score + cross-instance contribution exceeds it, but keeps the true total in raw_score', async () => {
    vi.mocked(scoreAccount).mockResolvedValueOnce(makeScoreResult({ score: 130, raw_score: 130, reasons: ['local reason'], signals: [{ key: 'local', score: 130 }] }))
    const account = makeAccount()
    const crossInstanceContrib = new Map([['123', { score: 50, reasons: ['reused invite request'], signals: [{ key: 'crossInstance', score: 50 }] }]])

    const result = await scoreAccountForPreview({ ...baseParams, account, crossInstanceContrib })

    expect(result.previewEntry.score).toBe(100)
    expect(result.previewEntry.raw_score).toBe(180)
    expect(result.previewEntry.reasons).toEqual(['local reason', 'reused invite request'])
    expect(result.signals).toEqual([{ key: 'local', score: 130 }, { key: 'crossInstance', score: 50 }])
    expect(result.previewEntry.predicted_action).toBe('suspended') // 100 >= suspend_threshold (90)
  })

  it('applies the 0 floor after the cross-instance contribution, so a big negative signal still outweighs it', async () => {
    vi.mocked(scoreAccount).mockResolvedValueOnce(makeScoreResult({ score: 0, raw_score: 0, net_score: -985 }))
    const crossInstanceContrib = new Map([['123', { score: 60, reasons: ['reused invite request'], signals: [{ key: 'crossInstance', score: 60 }] }]])

    const result = await scoreAccountForPreview({ ...baseParams, account: makeAccount(), crossInstanceContrib })

    expect(result.previewEntry.score).toBe(0)
    expect(result.previewEntry.raw_score).toBe(0)
    expect(result.previewEntry.predicted_action).toBe('none')
  })

  it('predicts suspended for an already-suspended account whose score crosses the suspend threshold', async () => {
    // decideAction is called with suspended:false regardless of the account's
    // real state — this is a preview/dry-run path, not a live scan, so an
    // already-actioned account should still show what it WOULD predict.
    vi.mocked(scoreAccount).mockResolvedValueOnce(makeScoreResult({ score: 95 }))
    const account = makeAccount({ suspended: true })

    const result = await scoreAccountForPreview({ ...baseParams, account })

    expect(result.previewEntry.predicted_action).toBe('suspended')
  })

  it('passes the batch signals through to scoreAccount unchanged', async () => {
    vi.mocked(scoreAccount).mockResolvedValueOnce(makeScoreResult())
    const account = makeAccount()
    const seenIps = new Map([['bucket', 3]])
    const seenDisplayNames = new Map([['test user', 2]])
    const inviteBatch = { registrationMode: 'approval' as const, exact: new Map(), skeleton: new Map() }
    const batchUsernames = ['victorinnoent', 'victorinnocen']
    const emailBatch = { mailboxes: new Map([['jsmith@gmail.com', 2]]), domains: new Map([['gmail.com', new Set(['jsmith@gmail.com'])]]) }
    const seenSubnets = new Map([['1.2.3.0/24', new Map([['123', new Set(['1.2.3.4'])]])]])

    await scoreAccountForPreview({ ...baseParams, account, seenIps, seenDisplayNames, inviteBatch, batchUsernames, emailBatch, seenSubnets })

    expect(scoreAccount).toHaveBeenCalledWith(
      account, 'en', 'https://test.social', 'token', null, seenIps, seenDisplayNames, {}, inviteBatch, batchUsernames, emailBatch, seenSubnets,
    )
  })

  it('reflects the account\'s real current status in account_status, independent of the suspended:false override used for prediction', async () => {
    vi.mocked(scoreAccount).mockResolvedValueOnce(makeScoreResult({ score: 10 }))
    const account = makeAccount({ suspended: true, silenced: true, approved: false })

    const result = await scoreAccountForPreview({ ...baseParams, account })

    expect(result.previewEntry.account_status).toEqual({
      suspended: true, silenced: true, disabled: false, approved: false, confirmed: true,
    })
  })
})

describe('applyAccountAction', () => {
  afterEach(() => vi.clearAllMocks())

  const actionAccount = { id: 'a1', username: 'alice' } as unknown as AdminAccount
  const accountStatus = { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true }
  const call = (overrides: {
    action?: Parameters<typeof applyAccountAction>[4]
    trigger?: Parameters<typeof applyAccountAction>[13]
    instanceId?: string
  } = {}) =>
    applyAccountAction(
      overrides.instanceId ?? '1', 'https://test.social', 'token', actionAccount,
      overrides.action ?? 'silenced', 60, 65, ['reason'], [], accountStatus, cfg(), null, null,
      overrides.trigger,
    )

  it('performs the Mastodon action and records it on success', async () => {
    vi.mocked(mastodonRequest).mockResolvedValueOnce({})
    const result = await call()
    expect(result).toMatchObject({ didAction: true, scopeError: false })
    expect(mastodonRequest).toHaveBeenCalledWith(
      'https://test.social', 'token', '/api/v1/admin/accounts/a1/action', 'POST',
      { type: 'silence', text: expect.any(String) },
    )
    expect(recordScannerAction).toHaveBeenCalledWith(expect.objectContaining({
      instanceId: '1', accountId: 'a1', action: 'silenced', source: 'scanner',
      username: 'alice', score: 60, rawScore: 65,
    }))
  })

  it('records the run trigger alongside the action', async () => {
    vi.mocked(mastodonRequest).mockResolvedValueOnce({})
    await call({ trigger: 'webhook' })
    expect(recordScannerAction).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'webhook' }))
  })

  it('removes the actioned account from the onboarding signup queue', async () => {
    vi.mocked(mastodonRequest).mockResolvedValueOnce({})
    await call()
    expect(deleteSignupQueueEntriesForAccount).toHaveBeenCalledWith('1', 'a1')
  })

  it('does not touch the onboarding queue when the Mastodon action fails', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('boom'))
    await call()
    expect(deleteSignupQueueEntriesForAccount).not.toHaveBeenCalled()
  })

  it('maps the action to the correct Mastodon action type', async () => {
    vi.mocked(mastodonRequest).mockResolvedValueOnce({})
    await call({ action: 'suspended' })
    expect(mastodonRequest).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.anything(), 'POST',
      expect.objectContaining({ type: 'suspend' }),
    )
  })

  it('rethrows a RateLimitError without recording the action', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new RateLimitError('reset'))
    await expect(call()).rejects.toBeInstanceOf(RateLimitError)
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('returns didAction:false without recording on a timeout', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
    const result = await call()
    expect(result).toMatchObject({ didAction: false, scopeError: false })
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('returns scopeError:true when the token lacks admin:write scope', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('outside the authorized scopes'))
    vi.mocked(isOutsideScopesError).mockReturnValueOnce(true)
    const result = await call()
    expect(result).toMatchObject({ didAction: false, scopeError: true })
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('returns didAction:false without recording on a duplicate-email validation error', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('Validation failed: E-mail address has already been taken'))
    vi.mocked(isDuplicateEmailError).mockReturnValueOnce(true)
    const result = await call()
    expect(result).toMatchObject({ didAction: false, scopeError: false })
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('returns didAction:false without recording when the account no longer exists', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('Record not found'))
    vi.mocked(isRecordNotFoundError).mockReturnValueOnce(true)
    const result = await call()
    expect(result).toMatchObject({ didAction: false, scopeError: false })
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('returns didAction:false without recording when the instance refuses the action', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('This action is not allowed'))
    vi.mocked(isNotPermittedError).mockReturnValueOnce(true)
    const result = await call()
    expect(result).toMatchObject({ didAction: false, scopeError: false })
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('swallows an unexpected error and returns didAction:false', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('server exploded'))
    const result = await call()
    expect(result).toMatchObject({ didAction: false, scopeError: false })
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('records the action when a 5xx turns out to have been applied', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('500'))
    vi.mocked(isServerError).mockReturnValueOnce(true)
    vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: { silenced: true }, next: null })
    const result = await call()
    expect(result).toMatchObject({ didAction: true, scopeError: false })
    expect(mastodonFetch).toHaveBeenCalledWith('https://test.social', 'token', '/api/v1/admin/accounts/a1')
    expect(recordScannerAction).toHaveBeenCalledWith(expect.objectContaining({
      accountId: 'a1', action: 'silenced', source: 'scanner', score: 60,
    }))
    expect(deleteSignupQueueEntriesForAccount).toHaveBeenCalledWith('1', 'a1')
  })

  it('checks the state the action sets, not just any negative state', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('500'))
    vi.mocked(isServerError).mockReturnValueOnce(true)
    vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: { silenced: true, disabled: false }, next: null })
    const result = await call({ action: 'frozen' })
    expect(result).toMatchObject({ didAction: false, scopeError: false })
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('returns didAction:false when a 5xx left the account unchanged', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('500'))
    vi.mocked(isServerError).mockReturnValueOnce(true)
    vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: { silenced: false }, next: null })
    const result = await call()
    expect(result).toMatchObject({ didAction: false, scopeError: false })
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('returns didAction:false when the follow-up lookup after a 5xx fails', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('500'))
    vi.mocked(isServerError).mockReturnValueOnce(true)
    vi.mocked(mastodonFetch).mockRejectedValueOnce(new Error('still down'))
    const result = await call()
    expect(result).toMatchObject({ didAction: false, scopeError: false })
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('rethrows a RateLimitError from the follow-up lookup after a 5xx', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('500'))
    vi.mocked(isServerError).mockReturnValueOnce(true)
    vi.mocked(mastodonFetch).mockRejectedValueOnce(new RateLimitError('reset'))
    await expect(call()).rejects.toBeInstanceOf(RateLimitError)
    expect(recordScannerAction).not.toHaveBeenCalled()
  })

  it('sends action requests for one instance one at a time', async () => {
    let inFlight = 0
    let maxInFlight = 0
    vi.mocked(mastodonRequest).mockImplementation(async () => {
      maxInFlight = Math.max(maxInFlight, ++inFlight)
      await new Promise(r => setTimeout(r, 5))
      inFlight--
      return {}
    })
    const results = await Promise.all([call(), call(), call()])
    vi.mocked(mastodonRequest).mockReset()
    expect(maxInFlight).toBe(1)
    expect(results).toMatchObject(Array(3).fill({ didAction: true, scopeError: false }))
  })

  it('does not hold up another instance', async () => {
    let release = () => {}
    vi.mocked(mastodonRequest)
      .mockImplementationOnce(() => new Promise(r => { release = () => r({}) }))
      .mockResolvedValueOnce({})
    const blocked = call()
    const other = await call({ instanceId: '2' })
    expect(other).toMatchObject({ didAction: true, scopeError: false })
    release()
    await blocked
  })

  it('still sends the next action after one fails', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({})
    const results = await Promise.all([call(), call()])
    expect(results).toMatchObject([
      { didAction: false, scopeError: false },
      { didAction: true, scopeError: false },
    ])
  })

  it('does not look the account up after a non-5xx failure', async () => {
    vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('server exploded'))
    await call()
    expect(mastodonFetch).not.toHaveBeenCalled()
  })

  describe('approving a pending account', () => {
    const pendingStatus = { ...accountStatus, approved: false }
    const approve = () =>
      applyAccountAction('1', 'https://test.social', 'token', actionAccount, 'approved', 4, 4, [], [], pendingStatus,
        cfg({ approve_enabled: true, approve_threshold: 10 }), null, null, 'webhook')

    it('calls the approve endpoint, records it, and keeps the account queued for onboarding', async () => {
      vi.mocked(mastodonRequest).mockResolvedValueOnce({})
      expect(await approve()).toMatchObject({ didAction: true, scopeError: false })
      expect(mastodonRequest).toHaveBeenCalledWith('https://test.social', 'token', '/api/v1/admin/accounts/a1/approve', 'POST', {})
      expect(recordScannerAction).toHaveBeenCalledWith(expect.objectContaining({
        action: 'approved', source: 'scanner', thresholds: expect.objectContaining({ approve: 10 }),
      }))
      expect(deleteSignupQueueEntriesForAccount).not.toHaveBeenCalled()
    })

    it('skips quietly when a moderator already approved it', async () => {
      vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('This action is not allowed'))
      vi.mocked(isNotPermittedError).mockReturnValueOnce(true)
      expect(await approve()).toMatchObject({ didAction: false, scopeError: false })
      expect(mastodonFetch).not.toHaveBeenCalled()
      expect(recordScannerAction).not.toHaveBeenCalled()
    })

    it('records the approve when a 5xx left the account approved', async () => {
      vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('500'))
      vi.mocked(isServerError).mockReturnValueOnce(true)
      vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: { ...accountStatus }, next: null })
      expect(await approve()).toMatchObject({ didAction: true, scopeError: false })
    })
  })

  describe('rejecting a pending account', () => {
    const pendingStatus = { ...accountStatus, approved: false }
    const reject = (config = cfg({ reject_enabled: true })) =>
      applyAccountAction('1', 'https://test.social', 'token', actionAccount, 'rejected', 88, 88, ['reason'], [], pendingStatus, config, null, null, 'webhook')

    it('calls the reject endpoint and records the reject with its threshold', async () => {
      vi.mocked(mastodonRequest).mockResolvedValueOnce({})
      expect(await reject()).toMatchObject({ didAction: true, scopeError: false })
      expect(mastodonRequest).toHaveBeenCalledWith('https://test.social', 'token', '/api/v1/admin/accounts/a1/reject', 'POST', {})
      expect(recordScannerAction).toHaveBeenCalledWith(expect.objectContaining({
        accountId: 'a1', action: 'rejected', source: 'scanner', trigger: 'webhook',
        thresholds: { silence: 50, freeze: 75, suspend: 90, reject: 85 },
      }))
      expect(deleteSignupQueueEntriesForAccount).toHaveBeenCalledWith('1', 'a1')
    })

    it('records nothing and tries nothing else when Mastodon refuses the reject', async () => {
      vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('This action is not allowed'))
      vi.mocked(isNotPermittedError).mockReturnValueOnce(true)
      expect(await reject()).toEqual({ didAction: false, scopeError: false })
      expect(mastodonRequest).toHaveBeenCalledTimes(1)
      expect(recordScannerAction).not.toHaveBeenCalled()
    })

    it('skips quietly when a bare 403 comes from an account losing its user', async () => {
      vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('Forbidden'))
      vi.mocked(isAccountWithoutUserError).mockReturnValueOnce(true)
      vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: { ...pendingStatus, email: null }, next: null })
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(await reject()).toEqual({ didAction: false, scopeError: false })
        expect(spy).not.toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
      expect(recordScannerAction).not.toHaveBeenCalled()
    })

    it('reports a bare 403 when the account still has its user', async () => {
      vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('Forbidden'))
      vi.mocked(isAccountWithoutUserError).mockReturnValueOnce(true)
      vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: { ...pendingStatus, email: 'a@b.c' }, next: null })
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(await reject()).toEqual({ didAction: false, scopeError: false })
        expect(spy).toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    })

    it('reports a bare 403 when the lookup has no email field, rather than reading it as a deletion', async () => {
      vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('Forbidden'))
      vi.mocked(isAccountWithoutUserError).mockReturnValueOnce(true)
      const { email: _email, ...withoutEmail } = { ...pendingStatus, email: 'a@b.c' }
      vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: withoutEmail, next: null })
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(await reject()).toEqual({ didAction: false, scopeError: false })
        expect(spy).toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    })

    it('skips quietly when a bare 403 comes from an account already gone', async () => {
      vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('Forbidden'))
      vi.mocked(isAccountWithoutUserError).mockReturnValueOnce(true)
      vi.mocked(mastodonFetch).mockRejectedValueOnce(new Error('Record not found'))
      vi.mocked(isRecordNotFoundError).mockImplementation((e) => e instanceof Error && e.message === 'Record not found')
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(await reject()).toEqual({ didAction: false, scopeError: false })
        expect(spy).not.toHaveBeenCalled()
        expect(recordScannerAction).not.toHaveBeenCalled()
      } finally {
        spy.mockRestore()
        vi.mocked(isRecordNotFoundError).mockReturnValue(false)
      }
    })

    it('lets a rate limit on the follow-up lookup stop the run', async () => {
      vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('Forbidden'))
      vi.mocked(isAccountWithoutUserError).mockReturnValueOnce(true)
      vi.mocked(mastodonFetch).mockRejectedValueOnce(new RateLimitError('rate limited'))
      await expect(reject()).rejects.toBeInstanceOf(RateLimitError)
      expect(recordScannerAction).not.toHaveBeenCalled()
    })

    it('records the reject when a 5xx left the account gone', async () => {
      vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('500'))
      vi.mocked(isServerError).mockReturnValueOnce(true)
      vi.mocked(mastodonFetch).mockRejectedValueOnce(new Error('Record not found'))
      // Only the follow-up lookup's error is a not-found, not the 500 itself.
      vi.mocked(isRecordNotFoundError).mockImplementation((e) => e instanceof Error && e.message === 'Record not found')
      try {
        expect(await reject()).toMatchObject({ didAction: true, scopeError: false })
        expect(recordScannerAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'rejected' }))
      } finally {
        vi.mocked(isRecordNotFoundError).mockReturnValue(false)
      }
    })

    it('does not record the reject when a 5xx left the account in place', async () => {
      vi.mocked(mastodonRequest).mockRejectedValueOnce(new Error('500'))
      vi.mocked(isServerError).mockReturnValueOnce(true)
      vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: { ...pendingStatus }, next: null })
      expect(await reject()).toMatchObject({ didAction: false, scopeError: false })
      expect(recordScannerAction).not.toHaveBeenCalled()
    })
  })
})

describe('resolveActionedInviterIds', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns an empty set without any lookups when inviterIds is empty', async () => {
    const result = await resolveActionedInviterIds('1', [], 'https://test.social', 'token')
    expect(result).toEqual(new Set())
    expect(getActionedAccountIds).not.toHaveBeenCalled()
    expect(mastodonFetch).not.toHaveBeenCalled()
  })

  it('includes ids already actioned in our DB without checking Mastodon', async () => {
    vi.mocked(getActionedAccountIds).mockResolvedValueOnce(new Set(['db1']))
    const result = await resolveActionedInviterIds('1', ['db1'], 'https://test.social', 'token')
    expect(result).toEqual(new Set(['db1']))
    expect(mastodonFetch).not.toHaveBeenCalled()
  })

  it('checks live Mastodon state for ids not already actioned in the DB', async () => {
    vi.mocked(getActionedAccountIds).mockResolvedValueOnce(new Set())
    vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: { silenced: true }, next: null })
    const result = await resolveActionedInviterIds('1', ['live1'], 'https://test.social', 'token')
    expect(result).toEqual(new Set(['live1']))
    expect(mastodonFetch).toHaveBeenCalledWith('https://test.social', 'token', '/api/v1/admin/accounts/live1')
  })

  it('excludes ids whose live state is not silenced/suspended/disabled', async () => {
    vi.mocked(getActionedAccountIds).mockResolvedValueOnce(new Set())
    vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: { silenced: false, suspended: false, disabled: false }, next: null })
    const result = await resolveActionedInviterIds('1', ['clean1'], 'https://test.social', 'token')
    expect(result).toEqual(new Set())
  })

  it('merges DB-actioned and live-checked ids', async () => {
    vi.mocked(getActionedAccountIds).mockResolvedValueOnce(new Set(['db1']))
    vi.mocked(mastodonFetch).mockResolvedValueOnce({ data: { suspended: true }, next: null })
    const result = await resolveActionedInviterIds('1', ['db1', 'live1'], 'https://test.social', 'token')
    expect(result).toEqual(new Set(['db1', 'live1']))
  })

  it('swallows a per-account lookup failure (excludes that id, keeps the rest)', async () => {
    vi.mocked(getActionedAccountIds).mockResolvedValueOnce(new Set())
    vi.mocked(mastodonFetch)
      .mockRejectedValueOnce(new Error('404 not found'))
      .mockResolvedValueOnce({ data: { silenced: true }, next: null })
    const result = await resolveActionedInviterIds('1', ['broken1', 'live1'], 'https://test.social', 'token')
    expect(result).toEqual(new Set(['live1']))
  })

  it('propagates a RateLimitError from a per-account lookup', async () => {
    vi.mocked(getActionedAccountIds).mockResolvedValueOnce(new Set())
    vi.mocked(mastodonFetch).mockRejectedValueOnce(new RateLimitError('reset'))
    await expect(resolveActionedInviterIds('1', ['live1'], 'https://test.social', 'token')).rejects.toBeInstanceOf(RateLimitError)
  })
})
