import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  getInstancesWithEnabledOnboardingPosts: vi.fn(),
  getEnabledOnboardingPosts: vi.fn(),
  getOnboardingPostMedia: vi.fn(),
  claimOnboardingSend: vi.fn(),
  setOnboardingSendStatusId: vi.fn(),
  deleteOnboardingSend: vi.fn(),
  deleteStaleClaimedOnboardingSends: vi.fn(),
  deleteOldOnboardingSends: vi.fn(),
  getOnboardingToken: vi.fn(),
  getInstanceById: vi.fn(),
  getInstanceSetting: vi.fn(),
  getOnboardingConfig: vi.fn(),
  setOnboardingLastReconciledAt: vi.fn(),
  setOnboardingLastSendWarning: vi.fn(),
  setOnboardingBudgetWarning: vi.fn(),
  getSignupQueueForInstance: vi.fn(),
  enqueueOnboardingSignup: vi.fn(),
  getClaimedSendKeysForInstance: vi.fn(),
  deleteOldSignupQueueEntries: vi.fn(),
  deleteCompletedSignupQueueEntries: vi.fn(),
  deleteSignupQueueEntry: vi.fn(),
  deleteStaleUnconfirmedSignups: vi.fn(),
  setSignupConfirmedAt: vi.fn(),
  setSignupConfirmedAtByAccount: vi.fn(),
  setSignupSkipReason: vi.fn(),
  countOnboardingSendsSince: vi.fn().mockReturnValue(0),
  deleteOnboardingSendsForAccount: vi.fn(),
  isEphemeralInstance: vi.fn(),
}))
vi.mock('./db/index.js', () => dbMocks)

const mastodonMocks = vi.hoisted(() => ({
  mastodonFetch: vi.fn(),
  postStatus: vi.fn(),
  uploadMedia: vi.fn(),
  resolveStatusIdFromUrl: vi.fn(),
  getRateLimitForToken: vi.fn(),
}))
vi.mock('./scanner-mastodon.js', async () => {
  const actual = await vi.importActual<typeof import('./scanner-mastodon.js')>('./scanner-mastodon.js')
  return { ...actual, ...mastodonMocks }
})

const scannerStateMocks = vi.hoisted(() => ({
  isScannerGloballyDisabled: vi.fn(),
}))
vi.mock('./scanner-state.js', () => scannerStateMocks)

import { runOnboardingTick } from './onboarding-scanner.js'
import { MastodonHttpError, RateLimitError } from './scanner-mastodon.js'

const TOKEN = { access_token: 'tok', instance_id: 1, id: 1, token_type: 'Bearer', scope: 'read write:statuses', username: null, display_name: null, color: null, app_user_id: null }
const INSTANCE = { id: 1, instance_url: 'https://example.social', client_id: null, client_secret: null, oauth_state: null, registered_scope: null }

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

// The account object as returned by a fresh per-account admin fetch
// (GET /api/v1/admin/accounts/:id): the only shape sendForInstance ever
// fetches from Mastodon directly now that discovery goes through the queue.
function makeAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: 'acct-1',
    username: 'alice',
    approved: true,
    confirmed: true,
    suspended: false,
    silenced: false,
    disabled: false,
    domain: null,
    account: { created_at: new Date().toISOString() },
    ...overrides,
  }
}

// A row as it would come back from the signup queue table. discovered_at
// (not account_created_at, or anything on the fetched account) is what
// delay/due calculations run against, see sendForInstance's pre-filter and
// per-post loop — a post is due N minutes after this queue entry was
// discovered, not N minutes after the account actually signed up, so a
// signup picked up late by reconciliation doesn't have every delay already
// elapsed the moment it's first seen.
function makeQueueEntry(overrides: Record<string, unknown> = {}) {
  const discovered_at = (overrides.discovered_at as number | undefined) ?? nowSeconds()
  return {
    id: 1, instance_id: 1, account_id: 'acct-1', account_username: 'alice',
    account_created_at: nowSeconds(), discovered_via: 'webhook' as const, discovered_at,
    // Default: observed confirmed at discovery (the normal webhook-at-signup
    // case), so max(discovered_at, confirmed_at) == discovered_at and the delay
    // anchor matches the pre-confirmation-feature behavior. Pass confirmed_at:
    // null to simulate an account not yet observed confirmed.
    confirmed_at: discovered_at,
    ...overrides,
  }
}

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: 1, instance_id: 1, enabled: true, post_type: 'status' as const,
    template: 'Welcome, @{{username}}!', visibility: 'unlisted' as const, delay_minutes: 0,
    quote_status_url: null, has_media: false, media_mime: null, media_alt_text: null,
    condition_match: 'all' as const, conditions: [] as { field: string; operator: string; value: number }[],
    target_locale: null as string | null, excluded_locales: [] as string[],
    created_at: 0, updated_at: 0,
    ...overrides,
  }
}

beforeEach(() => {
  // No image attached by default — most tests exercise plain text sends.
  dbMocks.getOnboardingPostMedia.mockReturnValue(null)
  mastodonMocks.postStatus.mockResolvedValue({ id: 'status-1', createdAt: 1_700_000_000, quoteAttached: null, url: 'https://example.social/@bot/status-1' })
  scannerStateMocks.isScannerGloballyDisabled.mockReturnValue(false)
  dbMocks.isEphemeralInstance.mockReturnValue(false)

  // Default discovery setup: a webhook is configured and reconciliation
  // just ran, so it's skipped and the queue already holds one eligible,
  // unclaimed entry. Most tests only care about send-time behavior
  // (conditions, language, errors), not discovery. Tests that DO care
  // about reconciliation override these in their own describe block.
  dbMocks.getInstanceSetting.mockReturnValue('a-secret')
  // max_posts_per_hour: 0 = unlimited, so the default pacing cap doesn't
  // interfere with tests that aren't specifically about pacing.
  dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, preferred_token_id: null, last_reconciled_at: nowSeconds(), max_posts_per_hour: 0 })
  dbMocks.getClaimedSendKeysForInstance.mockReturnValue(new Set())
  dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry()])
  mastodonMocks.mastodonFetch.mockResolvedValue({ data: makeAccount(), next: null })
})

afterEach(() => vi.clearAllMocks())

describe('runOnboardingTick', () => {
  it('does nothing when no instances have enabled posts', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([])
    await runOnboardingTick()
    expect(dbMocks.getOnboardingToken).not.toHaveBeenCalled()
    expect(dbMocks.deleteStaleClaimedOnboardingSends).toHaveBeenCalled()
    expect(dbMocks.deleteOldOnboardingSends).toHaveBeenCalled()
    expect(dbMocks.deleteOldSignupQueueEntries).toHaveBeenCalled()
  })

  it('sends nothing for an instance whose plan no longer includes onboarding', async () => {
    const { setEntitlementsHook, clearEntitlementsCache } = await import('./entitlements-hooks.js')
    setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: 60, actionLogRetentionDays: 7, webhookScanningEnabled: false,
      customListsEnabled: false, onboardingEnabled: false, externalScanApiEnabled: false, scheduledScanningEnabled: false, notificationsEnabled: false,
      timelineScanEnabled: false,
    }))
    clearEntitlementsCache()
    try {
      dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
      await runOnboardingTick()
      expect(dbMocks.getOnboardingToken).not.toHaveBeenCalled()
      expect(mastodonMocks.mastodonFetch).not.toHaveBeenCalled()
    } finally {
      setEntitlementsHook(null)
      clearEntitlementsCache()
    }
  })

  it('skips an instance with no stored token', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(null)
    await runOnboardingTick()
    expect(dbMocks.getInstanceById).not.toHaveBeenCalled()
    expect(mastodonMocks.mastodonFetch).not.toHaveBeenCalled()
  })

  it('skips an instance whose rate-limit budget is too low', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 5, reset: '' })
    await runOnboardingTick()
    expect(mastodonMocks.mastodonFetch).not.toHaveBeenCalled()
  })

  it('does nothing for any instance when the scanner is globally disabled (app-wide kill switch)', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    scannerStateMocks.isScannerGloballyDisabled.mockReturnValue(true)

    await runOnboardingTick()

    expect(dbMocks.getOnboardingToken).not.toHaveBeenCalled()
    expect(mastodonMocks.mastodonFetch).not.toHaveBeenCalled()
    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
    // The sweep functions still run — this is a pause on new activity, not a
    // reason to stop bounding table growth.
    expect(dbMocks.deleteStaleClaimedOnboardingSends).toHaveBeenCalled()
  })

  it('sends a due post to an eligible account and records the status id', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledWith('https://example.social', 'tok', '/api/v1/admin/accounts/acct-1')
    expect(dbMocks.claimOnboardingSend).toHaveBeenCalledWith(1, 1, 'acct-1', 'alice', {
      delayMinutes: 0, conditionMatch: 'all', conditions: [], targetLocale: null, excludedLocales: [],
    })
    expect(mastodonMocks.postStatus).toHaveBeenCalledWith(
      'https://example.social', 'tok', 'Welcome, @alice!', 'unlisted', 'onboarding-1-acct-1', [], undefined
    )
    expect(dbMocks.setOnboardingSendStatusId).toHaveBeenCalledWith(42, 'status-1', 1_700_000_000, 'https://example.social/@bot/status-1')
  })

  it("sends nothing unattended in the instance's Ephemeral mode", async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.isEphemeralInstance.mockReturnValue(true)
    await runOnboardingTick()
    expect(dbMocks.getOnboardingToken).not.toHaveBeenCalled()
    expect(mastodonMocks.postStatus).not.toHaveBeenCalled()
  })

  it('sends as an API caller, with their token rather than the chosen one, and counts what went out', async () => {
    const { sendOnboardingAsCaller } = await import('./onboarding-scanner.js')
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.isEphemeralInstance.mockReturnValue(true)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    const result = await sendOnboardingAsCaller(1 as unknown as string, { ...TOKEN, access_token: 'caller-tok' } as never)

    expect(result).toEqual({ ok: true, sent: 1, warnings: [] })
    expect(dbMocks.getOnboardingToken).not.toHaveBeenCalled()
    expect(mastodonMocks.postStatus).toHaveBeenCalledWith(
      'https://example.social', 'caller-tok', 'Welcome, @alice!', 'unlisted', 'onboarding-1-acct-1', [], undefined
    )
  })

  it("an API caller gets only this call's warnings, and the page's saved ones are left alone", async () => {
    const { sendOnboardingAsCaller } = await import('./onboarding-scanner.js')
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, last_reconciled_at: nowSeconds(), max_posts_per_hour: 0, last_send_warning: 'an old warning' })
    mastodonMocks.postStatus.mockRejectedValue(new MastodonHttpError('POST', '/api/v1/statuses', 403, 'forbidden'))

    const result = await sendOnboardingAsCaller(1 as unknown as string, TOKEN as never)

    expect(result).toEqual({ ok: true, sent: 0, warnings: ["Welcome posts weren't sent: the calling token lacks permission to post statuses (write:statuses)."] })
    // The queue blames the caller's token, not the account chosen on the page.
    expect(dbMocks.setSignupSkipReason).toHaveBeenCalledWith(expect.anything(), 1, expect.stringMatching(/token that last called the API lacks permission to post/))
    expect(dbMocks.setOnboardingLastSendWarning).not.toHaveBeenCalled()
    expect(dbMocks.setOnboardingBudgetWarning).not.toHaveBeenCalled()
  })

  it('tells an API caller when quiet hours held everything back', async () => {
    const { sendOnboardingAsCaller } = await import('./onboarding-scanner.js')
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    const hour = new Date().getUTCHours()
    dbMocks.getOnboardingConfig.mockReturnValue({
      enabled: true, last_reconciled_at: nowSeconds(), max_posts_per_hour: 0, quiet_hours_start: hour, quiet_hours_end: (hour + 1) % 24, quiet_hours_tz: 'UTC',
    })
    const result = await sendOnboardingAsCaller(1 as unknown as string, TOKEN as never)
    expect(result).toMatchObject({ ok: true, sent: 0, warnings: [expect.stringMatching(/^Nothing was sent: it's within quiet hours/)] })
    expect(mastodonMocks.postStatus).not.toHaveBeenCalled()
  })

  it('holds back only image posts when the image upload is refused, and still sends the rest', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue({ ...TOKEN, scope: 'read write:statuses write:media' })
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ id: 1, has_media: true }), makePost({ id: 2, template: 'Tips!' })])
    dbMocks.getOnboardingPostMedia.mockImplementation((postId: number) => postId === 1 ? { data: Buffer.from('x'), mime: 'image/png' } : null)
    dbMocks.claimOnboardingSend.mockReturnValueOnce(41).mockReturnValueOnce(42)
    mastodonMocks.uploadMedia.mockRejectedValue(new MastodonHttpError('POST', '/api/v2/media', 403, 'forbidden'))

    await runOnboardingTick()

    expect(dbMocks.deleteOnboardingSend).toHaveBeenCalledWith(41)
    expect(mastodonMocks.postStatus).toHaveBeenCalledTimes(1)
    expect(mastodonMocks.postStatus).toHaveBeenCalledWith('https://example.social', 'tok', 'Tips!', 'unlisted', 'onboarding-2-acct-1', [], undefined)
    expect(dbMocks.setOnboardingLastSendWarning).toHaveBeenCalledWith(1, expect.stringMatching(/lacks permission to upload images/))
    expect(dbMocks.setOnboardingLastSendWarning).not.toHaveBeenCalledWith(1, null)
    expect(dbMocks.setSignupSkipReason).toHaveBeenCalledWith(expect.anything(), 1, expect.stringMatching(/the sending account lacks permission to upload images/))
  })

  it("keeps the refused-image warning while later accounts' text posts go out, trying no more uploads", async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue({ ...TOKEN, scope: 'read write:statuses write:media' })
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry(), makeQueueEntry({ id: 2, account_id: 'acct-2', account_username: 'bob' })])
    mastodonMocks.mastodonFetch.mockImplementation(async (_url: string, _tok: string, path: string) =>
      ({ data: path.endsWith('acct-2') ? makeAccount({ id: 'acct-2', username: 'bob' }) : makeAccount(), next: null }))
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ id: 1, has_media: true }), makePost({ id: 2, template: 'Tips!' })])
    dbMocks.getOnboardingPostMedia.mockImplementation((postId: number) => postId === 1 ? { data: Buffer.from('x'), mime: 'image/png' } : null)
    let claim = 40
    dbMocks.claimOnboardingSend.mockImplementation(() => ++claim)
    mastodonMocks.uploadMedia.mockRejectedValue(new MastodonHttpError('POST', '/api/v2/media', 403, 'forbidden'))

    await runOnboardingTick()

    expect(mastodonMocks.uploadMedia).toHaveBeenCalledTimes(1)
    expect(mastodonMocks.postStatus).toHaveBeenCalledTimes(2)
    expect(dbMocks.setOnboardingLastSendWarning).not.toHaveBeenCalledWith(1, null)
  })

  it("gives an API caller advice for a caller, not the page's", async () => {
    const { sendOnboardingAsCaller } = await import('./onboarding-scanner.js')
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 3, reset: '' })
    const result = await sendOnboardingAsCaller(1 as unknown as string, TOKEN as never)
    expect(result).toEqual({ ok: true, sent: 0, warnings: ['Nothing was sent: the calling token had only 3 of 300 Mastodon API requests left. Call again once its rate limit resets.'] })
  })

  it.each([
    ['refused', new MastodonHttpError('GET', '/api/v1/admin/accounts', 403, 'forbidden'), /refused the request for new accounts \(the token needs admin:read:accounts\)/],
    ['unreachable', Object.assign(new Error('timed out'), { name: 'TimeoutError' }), /couldn't be reached or failed the request for new accounts\. /],
    ['failed', new MastodonHttpError('GET', '/api/v1/admin/accounts', 503, 'unavailable'), /^(?!.*admin:read).*couldn't be reached or failed/],
    ['rate limited', new RateLimitError(null), /hit its Mastodon API rate limit/],
  ])('tells an API caller when checking for new sign-ups was %s', async (_case, err, warning) => {
    const { sendOnboardingAsCaller } = await import('./onboarding-scanner.js')
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getSignupQueueForInstance.mockReturnValue([])
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, last_reconciled_at: null, max_posts_per_hour: 0 })
    mastodonMocks.mastodonFetch.mockRejectedValue(err)

    const result = await sendOnboardingAsCaller(1 as unknown as string, TOKEN as never)

    expect(result).toMatchObject({ ok: true, sent: 0, warnings: [expect.stringMatching(warning)] })
    expect(dbMocks.setOnboardingLastSendWarning).not.toHaveBeenCalled()
  })

  it("doesn't put the sign-up check's API warning on the page when a scheduled run's check fails", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getSignupQueueForInstance.mockReturnValue([])
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, last_reconciled_at: null, max_posts_per_hour: 0 })
    mastodonMocks.mastodonFetch.mockRejectedValue(new MastodonHttpError('GET', '/api/v1/admin/accounts', 403, 'forbidden'))

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalled()
    expect(dbMocks.setOnboardingLastSendWarning).not.toHaveBeenCalledWith(1, expect.stringMatching(/New sign-ups weren't checked/))
    expect(dbMocks.setOnboardingBudgetWarning).not.toHaveBeenCalledWith(1, expect.stringMatching(/New sign-ups weren't checked/))
  })

  it('refuses an API send when welcome posts are off or none is switched on', async () => {
    const { sendOnboardingAsCaller } = await import('./onboarding-scanner.js')
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([])
    expect(await sendOnboardingAsCaller('1', TOKEN as never)).toEqual({ ok: false, status: 409, error: 'Welcome posts are off, or no welcome post is switched on.' })
  })

  it('uploads the attached image and passes its media id to postStatus', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue({ ...TOKEN, scope: 'read:accounts write:statuses write:media' })
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ has_media: true, media_alt_text: 'A photo' })])
    dbMocks.getOnboardingPostMedia.mockReturnValue({ data: Buffer.from('fake-image'), mime: 'image/png' })
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    mastodonMocks.uploadMedia.mockResolvedValue({ id: 'media-1' })

    await runOnboardingTick()

    expect(mastodonMocks.uploadMedia).toHaveBeenCalledWith(
      'https://example.social', 'tok', Buffer.from('fake-image'), 'image/png', 'A photo'
    )
    expect(mastodonMocks.postStatus).toHaveBeenCalledWith(
      'https://example.social', 'tok', 'Welcome, @alice!', 'unlisted', 'onboarding-1-acct-1', ['media-1'], undefined
    )
  })

  it('holds back only the image post when the token cannot upload media, and still sends text posts', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN) // write:statuses without write:media
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ id: 1, has_media: true }), makePost({ id: 2 })])
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(mastodonMocks.uploadMedia).not.toHaveBeenCalled()
    expect(dbMocks.claimOnboardingSend).toHaveBeenCalledTimes(1)
    expect(mastodonMocks.postStatus).toHaveBeenCalledTimes(1)
    expect(mastodonMocks.postStatus).toHaveBeenCalledWith(
      'https://example.social', 'tok', 'Welcome, @alice!', 'unlisted', 'onboarding-2-acct-1', [], undefined
    )
    // The warning is worked out when the tab asks for it, not stored.
    const { imagePostsHeldBackWarning } = await import('./onboarding-scanner.js')
    expect(imagePostsHeldBackWarning(TOKEN, [{ has_media: true }])).toContain('sign out and sign in again')
    expect(imagePostsHeldBackWarning(TOKEN, [{ has_media: false }])).toBeNull()
    expect(imagePostsHeldBackWarning({ scope: 'write:statuses write:media' }, [{ has_media: true }])).toBeNull()
    expect(imagePostsHeldBackWarning({ scope: 'read:accounts' }, [{ has_media: true }])).toBeNull()
  })

  it('quotes the resolved status (with its own text) for a quote-type post', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({ post_type: 'quote', template: 'Check this out, @{{username}}!', quote_status_url: 'https://example.social/@admin/999', visibility: 'public' }),
    ])
    mastodonMocks.resolveStatusIdFromUrl.mockResolvedValue('999')
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    mastodonMocks.postStatus.mockResolvedValue({ id: 'status-2', createdAt: 1_700_000_000, quoteAttached: true, url: 'https://example.social/@bot/status-2' })

    await runOnboardingTick()

    expect(mastodonMocks.resolveStatusIdFromUrl).toHaveBeenCalledWith(
      'https://example.social', 'tok', 'https://example.social/@admin/999'
    )
    expect(mastodonMocks.postStatus).toHaveBeenCalledWith(
      'https://example.social', 'tok', 'Check this out, @alice!', 'public', 'onboarding-1-acct-1', [], '999'
    )
    expect(dbMocks.setOnboardingSendStatusId).toHaveBeenCalledWith(42, 'status-2', 1_700_000_000, 'https://example.social/@bot/status-2')
  })

  it('logs a warning (but still records the send) when the quote does not attach', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({ post_type: 'quote', quote_status_url: 'https://example.social/@admin/999' }),
    ])
    mastodonMocks.resolveStatusIdFromUrl.mockResolvedValue('999')
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    mastodonMocks.postStatus.mockResolvedValue({ id: 'status-2', createdAt: 1_700_000_000, quoteAttached: false, url: 'https://example.social/@bot/status-2' })

    await runOnboardingTick()

    expect(dbMocks.setOnboardingSendStatusId).toHaveBeenCalledWith(42, 'status-2', 1_700_000_000, 'https://example.social/@bot/status-2')
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("the quote didn't attach"))
    warnSpy.mockRestore()
  })

  it('skips a quote-type post for every account this tick when its URL cannot be resolved', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({ post_type: 'quote', quote_status_url: 'https://example.social/@admin/gone' }),
    ])
    mastodonMocks.resolveStatusIdFromUrl.mockResolvedValue(null)

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
    expect(mastodonMocks.postStatus).not.toHaveBeenCalled()
  })

  it('skips a post whose delay has not elapsed yet, without fetching account details (pre-filter)', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 4320 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ delay_minutes: 4320 })])
    // Discovered just now, nowhere near the post's 3-day delay.
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry({ discovered_at: nowSeconds() })])

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).not.toHaveBeenCalled()
    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
  })

  it('fetches account details once a post\'s delay has elapsed', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 4320 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ delay_minutes: 4320 })])
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry({ discovered_at: nowSeconds() - 4320 * 60 - 10 })])
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledWith('https://example.social', 'tok', '/api/v1/admin/accounts/acct-1')
    expect(dbMocks.claimOnboardingSend).toHaveBeenCalled()
  })

  it('stamps confirmed_at the first tick it observes an account confirmed, and sends a 0-delay post that same tick', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ delay_minutes: 0 })])
    // Not yet observed confirmed; the fresh fetch now says confirmed.
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry({ discovered_at: nowSeconds(), confirmed_at: null })])
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(dbMocks.setSignupConfirmedAt).toHaveBeenCalledWith(1, 1, expect.any(Number))
    expect(dbMocks.claimOnboardingSend).toHaveBeenCalled()
  })

  it('anchors the delay to confirmation, not discovery: a long-discovered account that only just confirmed does not fire an already-elapsed post', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 4320 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ delay_minutes: 4320 })])
    // Discovered 3+ days ago (post is "due" by discovered_at, so it's fetched),
    // but confirmation is only being observed now — the clock restarts here.
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry({ discovered_at: nowSeconds() - 4320 * 60 - 10, confirmed_at: null })])

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalled()
    expect(dbMocks.setSignupConfirmedAt).toHaveBeenCalledWith(1, 1, expect.any(Number))
    // Delay has NOT elapsed since confirmation (which is now), so nothing sends.
    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
  })

  it('does not re-stamp confirmed_at once set, and sends when the delay has elapsed since confirmation', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 4320 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ delay_minutes: 4320 })])
    // Confirmed 3+ days ago; discovery even earlier. Delay elapsed since confirmation.
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry({
      discovered_at: nowSeconds() - 5000 * 60, confirmed_at: nowSeconds() - 4320 * 60 - 10,
    })])
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(dbMocks.setSignupConfirmedAt).not.toHaveBeenCalled()
    expect(dbMocks.claimOnboardingSend).toHaveBeenCalled()
  })

  it('does not fetch account details when every enabled post is already claimed for that account', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ id: 1 })])
    dbMocks.getClaimedSendKeysForInstance.mockReturnValue(new Set(['1:acct-1']))

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).not.toHaveBeenCalled()
    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
  })

  it('sends when the account meets a numeric condition', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({ conditions: [{ field: 'followers_count', operator: '>', value: 5 }] }),
    ])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ account: { created_at: new Date().toISOString(), followers_count: 10 } }), next: null,
    })
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).toHaveBeenCalledWith(1, 1, 'acct-1', 'alice', {
      delayMinutes: 0, conditionMatch: 'all', conditions: [{ field: 'followers_count', operator: '>', value: 5 }],
      targetLocale: null, excludedLocales: [],
    })
    expect(mastodonMocks.postStatus).toHaveBeenCalled()
  })

  it('does not send (but does not error) when the account fails a numeric condition, leaving it unclaimed for a retry next tick', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({ conditions: [{ field: 'followers_count', operator: '>', value: 5 }] }),
    ])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ account: { created_at: new Date().toISOString(), followers_count: 2 } }), next: null,
    })

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
    expect(mastodonMocks.postStatus).not.toHaveBeenCalled()
  })

  it('evaluates has_avatar / has_bio from the account profile', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({ conditions: [{ field: 'has_avatar', operator: '=', value: 1 }, { field: 'has_bio', operator: '=', value: 1 }] }),
    ])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({
        account: {
          created_at: new Date().toISOString(),
          avatar: 'https://example.social/avatars/original/missing.png',
          note: '<p>  </p>',
        },
      }),
      next: null,
    })

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
  })

  it('evaluates has_header, has_display_name, is_bot, has_invite_request, and profile_fields_count', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({
        conditions: [
          { field: 'has_header', operator: '=', value: 1 },
          { field: 'has_display_name', operator: '=', value: 1 },
          { field: 'is_bot', operator: '=', value: 0 },
          { field: 'has_invite_request', operator: '=', value: 1 },
          { field: 'profile_fields_count', operator: '>=', value: 2 },
        ],
      }),
    ])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({
        invite_request: 'I promise to be nice',
        account: {
          created_at: new Date().toISOString(),
          header: 'https://example.social/headers/original/custom.png',
          display_name: 'Alice',
          bot: false,
          fields: [{ name: 'a', value: '1', verified_at: null }, { name: 'b', value: '2', verified_at: null }],
        },
      }),
      next: null,
    })
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).toHaveBeenCalled()
  })

  it('does not send when a self-reported bot fails an is_bot: false condition', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({ conditions: [{ field: 'is_bot', operator: '=', value: 0 }] }),
    ])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ account: { created_at: new Date().toISOString(), bot: true } }), next: null,
    })

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
  })

  it('"any" match sends if at least one condition passes', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({
        condition_match: 'any',
        conditions: [
          { field: 'followers_count', operator: '>', value: 100 },
          { field: 'statuses_count', operator: '>=', value: 1 },
        ],
      }),
    ])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ account: { created_at: new Date().toISOString(), followers_count: 0, statuses_count: 1 } }), next: null,
    })
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).toHaveBeenCalled()
  })

  it('sends a language-targeted post to an account with a matching locale', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ target_locale: 'de' })])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ locale: 'DE', account: { created_at: new Date().toISOString() } }), next: null,
    })
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).toHaveBeenCalled()
  })

  it('does not send a language-targeted post to an account with a different locale', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ target_locale: 'de' })])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ locale: 'en', account: { created_at: new Date().toISOString() } }), next: null,
    })

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
  })

  it('does not send a language-targeted post to an account with no locale set', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ target_locale: 'de' })])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ account: { created_at: new Date().toISOString() } }), next: null,
    })

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
  })

  it('a language mismatch blocks the send even when an "any" condition would otherwise pass', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({
        target_locale: 'de',
        condition_match: 'any',
        conditions: [{ field: 'followers_count', operator: '>=', value: 0 }],
      }),
    ])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ locale: 'en', account: { created_at: new Date().toISOString(), followers_count: 100 } }), next: null,
    })

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
  })

  it('a post with no target_locale sends regardless of the account locale', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ target_locale: null })])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ locale: 'ja', account: { created_at: new Date().toISOString() } }), next: null,
    })
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).toHaveBeenCalled()
  })

  it('a fallback post (no target_locale) skips an account whose locale is in excluded_locales', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ target_locale: null, excluded_locales: ['fr', 'de'] })])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ locale: 'FR', account: { created_at: new Date().toISOString() } }), next: null,
    })

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
  })

  it('a fallback post sends to an account whose locale is not in excluded_locales', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ target_locale: null, excluded_locales: ['fr', 'de'] })])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ locale: 'en', account: { created_at: new Date().toISOString() } }), next: null,
    })
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).toHaveBeenCalled()
  })

  it('a fallback post sends to an account with no locale set', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ target_locale: null, excluded_locales: ['fr', 'de'] })])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ account: { created_at: new Date().toISOString() } }), next: null,
    })
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).toHaveBeenCalled()
  })

  it('a French post plus a French-excluding fallback post together send exactly one post to a French account', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([
      makePost({ id: 1, target_locale: 'fr' }),
      makePost({ id: 2, target_locale: null, excluded_locales: ['fr'] }),
    ])
    mastodonMocks.mastodonFetch.mockResolvedValue({
      data: makeAccount({ locale: 'fr', account: { created_at: new Date().toISOString() } }), next: null,
    })
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).toHaveBeenCalledTimes(1)
    expect(dbMocks.claimOnboardingSend).toHaveBeenCalledWith(1, 1, 'acct-1', 'alice', {
      delayMinutes: 0, conditionMatch: 'all', conditions: [], targetLocale: 'fr', excludedLocales: [],
    })
  })

  it('does not send when the account is already claimed for that post', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.claimOnboardingSend.mockReturnValue(null)

    await runOnboardingTick()

    expect(mastodonMocks.postStatus).not.toHaveBeenCalled()
  })

  // Actioned/remote accounts never flip back to eligible, so the tick
  // also drops their queue entry (otherwise they'd sit "overdue" until
  // the 200-day GC — the completed-queue sweep can't clear them because
  // they never send). Unapproved/unconfirmed is transient (an account
  // approved later should still onboard), so those stay queued.
  it.each([
    { overrides: { suspended: true }, label: 'suspended', removes: true },
    { overrides: { silenced: true }, label: 'silenced', removes: true },
    { overrides: { disabled: true }, label: 'disabled', removes: true },
    { overrides: { domain: 'remote.example' }, label: 'remote', removes: true },
    { overrides: { approved: false }, label: 'unapproved', removes: false },
    { overrides: { confirmed: false }, label: 'unconfirmed', removes: false },
    { overrides: { username: '' }, label: 'usernameless', removes: false },
  ])('skips a $label account (removes from queue: $removes)', async ({ overrides, removes }) => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    mastodonMocks.mastodonFetch.mockResolvedValue({ data: makeAccount(overrides), next: null })

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
    if (removes) {
      expect(dbMocks.deleteSignupQueueEntry).toHaveBeenCalledWith(1, 1)
    } else {
      expect(dbMocks.deleteSignupQueueEntry).not.toHaveBeenCalled()
    }
  })

  it('drops the queue entry for an account the fresh fetch says no longer exists (404), without throwing', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    mastodonMocks.mastodonFetch.mockRejectedValue(new MastodonHttpError('GET', '/api/v1/admin/accounts/acct-1', 404, 'not found'))

    await expect(runOnboardingTick()).resolves.toBeUndefined()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
    expect(dbMocks.deleteSignupQueueEntry).toHaveBeenCalledWith(1, 1)
  })

  it('retracts the claim on a definite 4xx (non-403) refusal', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    mastodonMocks.postStatus.mockRejectedValue(new MastodonHttpError('POST', '/api/v1/statuses', 422, 'bad'))

    await runOnboardingTick()

    expect(dbMocks.deleteOnboardingSend).toHaveBeenCalledWith(42)
  })

  it('leaves the claim in place on a 403 (scope issue) and stops the instance for this tick', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost(), makePost({ id: 2 })])
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    mastodonMocks.postStatus.mockRejectedValue(new MastodonHttpError('POST', '/api/v1/statuses', 403, 'no scope'))

    await runOnboardingTick()

    expect(dbMocks.deleteOnboardingSend).not.toHaveBeenCalled()
    // Only the first post's claim was attempted before the 403 stopped the instance.
    expect(dbMocks.claimOnboardingSend).toHaveBeenCalledTimes(1)
    // Surfaced to the admin (GET /api/onboarding/config), not just logged.
    expect(dbMocks.setOnboardingLastSendWarning).toHaveBeenCalledWith(1, expect.stringContaining('lacks permission to post statuses'))
  })

  it('clears a previously-set send warning after a successful send', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.claimOnboardingSend.mockReturnValue(42)

    await runOnboardingTick()

    expect(mastodonMocks.postStatus).toHaveBeenCalled()
    expect(dbMocks.setOnboardingLastSendWarning).toHaveBeenCalledWith(1, null)
  })

  it('always runs the sweep functions (including signup queue GC) at the end of the tick', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(null)

    await runOnboardingTick()

    expect(dbMocks.deleteStaleClaimedOnboardingSends).toHaveBeenCalledTimes(1)
    expect(dbMocks.deleteCompletedSignupQueueEntries).toHaveBeenCalledTimes(1)
    expect(dbMocks.deleteOldOnboardingSends).toHaveBeenCalledTimes(1)
    expect(dbMocks.deleteStaleUnconfirmedSignups).toHaveBeenCalledTimes(1)
    expect(dbMocks.deleteOldSignupQueueEntries).toHaveBeenCalledTimes(1)
  })

  // The Privacy Policy and DPA state these periods.
  it('deletes send records after 182 days and queue entries after 200', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([])
    const before = Math.floor(Date.now() / 1000)

    await runOnboardingTick()

    const day = 24 * 60 * 60
    expect(before - dbMocks.deleteOldOnboardingSends.mock.calls[0][0]).toBeCloseTo(182 * day, -1)
    expect(before - dbMocks.deleteOldSignupQueueEntries.mock.calls[0][0]).toBeCloseTo(200 * day, -1)
  })
})

describe('budget-aware throttling and starvation warnings', () => {
  const manyDue = (n: number) =>
    Array.from({ length: n }, (_, i) => makeQueueEntry({ account_id: `acct-${i}`, account_username: `u${i}` }))

  it('defers the whole tick and records a budget warning when remaining is below the reserve', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getSignupQueueForInstance.mockReturnValue(manyDue(3))
    // 100 remaining < 150 reserve.
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 100, reset: '' })

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).not.toHaveBeenCalled()
    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
    expect(dbMocks.setOnboardingBudgetWarning).toHaveBeenCalledWith(1, expect.stringContaining('paused'))
  })

  it('stops mid-loop once the live budget would dip below the reserve, and warns', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getSignupQueueForInstance.mockReturnValue(manyDue(5))
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    // Simulate real consumption: each request drops remaining. Starting at 155
    // with reserve 150, the per-iteration recheck allows two accounts (155, 152)
    // then stops before the third (149 < 150). This is request-aware, not a flat
    // account count.
    let remaining = 155
    mastodonMocks.getRateLimitForToken.mockImplementation(() => ({ limit: 300, remaining, reset: '' }))
    mastodonMocks.mastodonFetch.mockImplementation(async () => { remaining -= 3; return { data: makeAccount(), next: null } })

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledTimes(2)
    expect(dbMocks.setOnboardingBudgetWarning).toHaveBeenCalledWith(1, expect.stringContaining('2 of 5'))
  })

  it('falls back to the fixed cold-cache cap when there is no rate-limit reading yet', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getSignupQueueForInstance.mockReturnValue(manyDue(120))
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    // No cached reading.
    mastodonMocks.getRateLimitForToken.mockReturnValue(null)

    await runOnboardingTick()

    // ONBOARDING_MAX_FETCHES_PER_TICK = 100.
    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledTimes(100)
    expect(dbMocks.setOnboardingBudgetWarning).toHaveBeenCalledWith(1, expect.stringContaining('100 of 120'))
  })

  it('clears the budget warning on a clean, uncapped tick', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry()])
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })

    await runOnboardingTick()

    expect(dbMocks.setOnboardingBudgetWarning).toHaveBeenCalledWith(1, null)
  })

  it('processes confirmed-and-due accounts before not-yet-confirmed ones when the budget is tight', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    // An unconfirmed account discovered long ago (oldest anchor, so pure
    // oldest-first would put it first) plus a freshly-confirmed one. Budget only
    // allows one fetch; the confirmed account must win.
    dbMocks.getSignupQueueForInstance.mockReturnValue([
      makeQueueEntry({ account_id: 'stale-unconfirmed', account_username: 'ghost', discovered_at: nowSeconds() - 6 * 24 * 3600, confirmed_at: null }),
      makeQueueEntry({ account_id: 'confirmed', account_username: 'realuser', discovered_at: nowSeconds() - 60, confirmed_at: nowSeconds() - 60 }),
    ])
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    // Room for exactly one fetch before dropping below the reserve.
    let remaining = 152
    mastodonMocks.getRateLimitForToken.mockImplementation(() => ({ limit: 300, remaining, reset: '' }))
    mastodonMocks.mastodonFetch.mockImplementation(async () => { remaining -= 3; return { data: makeAccount(), next: null } })

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledTimes(1)
    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledWith('https://example.social', 'tok', '/api/v1/admin/accounts/confirmed')
  })

  it('does not fetch a confirmed account whose delay has not elapsed since confirmation (pre-filter uses the confirmed anchor)', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 4320 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ delay_minutes: 4320 })])
    // Discovered long ago (would be "due" by discovered_at), but confirmed just
    // now: the confirmed anchor means the delay has NOT elapsed, so no fetch.
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry({
      discovered_at: nowSeconds() - 5000 * 60, confirmed_at: nowSeconds(),
    })])

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).not.toHaveBeenCalled()
  })
})

describe('send controls (quiet hours + pacing) and explainability', () => {
  // A quiet-hours window guaranteed to contain "now", in UTC.
  const nowHour = new Date().getUTCHours()
  const quietNow = { quiet_hours_start: nowHour, quiet_hours_end: (nowHour + 1) % 24, quiet_hours_tz: 'UTC' }

  it('holds all sends during quiet hours (but does not error)', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, preferred_token_id: null, last_reconciled_at: nowSeconds(), ...quietNow })
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry()])

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).not.toHaveBeenCalled()
    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
    // The hold must be explained on the due account, not left as a stale/blank reason.
    expect(dbMocks.setSignupSkipReason).toHaveBeenCalledWith(1, 1, expect.stringContaining('quiet hours'))
  })

  it('stops after the hourly pacing cap and records a pacing warning', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, preferred_token_id: null, last_reconciled_at: nowSeconds(), max_posts_per_hour: 1 })
    dbMocks.countOnboardingSendsSince.mockReturnValue(0)
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    dbMocks.getSignupQueueForInstance.mockReturnValue([
      makeQueueEntry({ account_id: 'a0', account_username: 'u0' }),
      makeQueueEntry({ account_id: 'a1', account_username: 'u1' }),
      makeQueueEntry({ account_id: 'a2', account_username: 'u2' }),
    ])

    await runOnboardingTick()

    // One account processed (one post sent), then paced out before the rest.
    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledTimes(1)
    expect(dbMocks.setOnboardingBudgetWarning).toHaveBeenCalledWith(1, expect.stringContaining('per hour'))
    // The accounts we won't reach this tick get an explanatory paced-out reason.
    expect(dbMocks.setSignupSkipReason).toHaveBeenCalledWith(expect.anything(), 1, expect.stringContaining('hourly send limit'))
  })

  it('records a skip reason when a due post is withheld on an unmet condition', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({
      conditions: [{ field: 'followers_count', operator: 'gte', value: 5 }], condition_match: 'all',
    })])
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry()])
    mastodonMocks.mastodonFetch.mockResolvedValue({ data: makeAccount({ account: { ...makeAccount().account, followers_count: 0 } }), next: null })

    await runOnboardingTick()

    expect(dbMocks.claimOnboardingSend).not.toHaveBeenCalled()
    expect(dbMocks.setSignupSkipReason).toHaveBeenCalledWith(1, 1, expect.stringContaining('conditions'))
  })

  it('applies the default hourly cap when max_posts_per_hour is unset (null)', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    // Never configured → falls back to DEFAULT_MAX_POSTS_PER_HOUR (30).
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, preferred_token_id: null, last_reconciled_at: nowSeconds(), max_posts_per_hour: null })
    dbMocks.countOnboardingSendsSince.mockReturnValue(0)
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    dbMocks.getSignupQueueForInstance.mockReturnValue(
      Array.from({ length: 40 }, (_, i) => makeQueueEntry({ account_id: `a${i}`, account_username: `u${i}` })),
    )

    await runOnboardingTick()

    // Sends 30 (the default), then paces out before the remaining 10.
    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledTimes(30)
    expect(dbMocks.setOnboardingBudgetWarning).toHaveBeenCalledWith(1, expect.stringContaining('per hour'))
  })

  it('treats an explicit 0 as unlimited (no pacing)', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, preferred_token_id: null, last_reconciled_at: nowSeconds(), max_posts_per_hour: 0 })
    dbMocks.claimOnboardingSend.mockReturnValue(42)
    dbMocks.getSignupQueueForInstance.mockReturnValue(
      Array.from({ length: 40 }, (_, i) => makeQueueEntry({ account_id: `a${i}`, account_username: `u${i}` })),
    )

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledTimes(40)
  })

  it('records a skip reason for an unconfirmed account', async () => {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    // confirmed_at null so it's fetched; the live account is still unconfirmed.
    dbMocks.getSignupQueueForInstance.mockReturnValue([makeQueueEntry({ confirmed_at: null })])
    mastodonMocks.mastodonFetch.mockResolvedValue({ data: makeAccount({ confirmed: false }), next: null })

    await runOnboardingTick()

    expect(dbMocks.setSignupSkipReason).toHaveBeenCalledWith(1, 1, expect.stringContaining('confirmed'))
  })
})

describe('reconciliation (signup discovery)', () => {
  // Every test here leaves the queue empty, so nothing is ever "due" and the
  // per-account fetch path never fires; this isolates reconciliation's own
  // bulk-fetch/pagination behavior from the send-time behavior covered above.
  function baseSetup() {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getSignupQueueForInstance.mockReturnValue([])
  }

  it('reconciles via a bulk fetch when no webhook is configured, enqueueing each discovered account', async () => {
    baseSetup()
    dbMocks.getInstanceSetting.mockReturnValue(null)
    mastodonMocks.mastodonFetch.mockResolvedValueOnce({
      data: [
        { id: 'a1', username: 'a1', account: { created_at: new Date().toISOString() } },
        { id: 'a2', username: 'a2', account: { created_at: new Date().toISOString() } },
      ],
      next: null,
    })

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledWith(
      'https://example.social', 'tok', 'https://example.social/api/v1/admin/accounts?local=true&order=new&limit=80'
    )
    expect(dbMocks.enqueueOnboardingSignup).toHaveBeenCalledWith(1, expect.objectContaining({ accountId: 'a1', discoveredVia: 'reconciliation' }))
    expect(dbMocks.enqueueOnboardingSignup).toHaveBeenCalledWith(1, expect.objectContaining({ accountId: 'a2', discoveredVia: 'reconciliation' }))
    expect(dbMocks.setOnboardingLastReconciledAt).toHaveBeenCalledWith(1, expect.any(Number))
  })

  // Regression guard: onboarding_signup_queue.account_username is NOT NULL,
  // and ON CONFLICT (instance_id, account_id) DO NOTHING (unlike the old
  // INSERT OR IGNORE it replaced) doesn't suppress that violation — a
  // malformed admin-API response used to be silently dropped and must not
  // now throw and abort processing of the other, well-formed accounts on
  // the same page.
  it('skips a malformed account (missing username) without throwing or aborting the rest of the page', async () => {
    baseSetup()
    dbMocks.getInstanceSetting.mockReturnValue(null)
    mastodonMocks.mastodonFetch.mockResolvedValueOnce({
      data: [
        { id: 'a1', username: 'a1', account: { created_at: new Date().toISOString() } },
        { id: 'bad', username: undefined, account: { created_at: new Date().toISOString() } },
        { id: 'a2', username: 'a2', account: { created_at: new Date().toISOString() } },
      ],
      next: null,
    })

    await expect(runOnboardingTick()).resolves.not.toThrow()

    expect(dbMocks.enqueueOnboardingSignup).toHaveBeenCalledWith(1, expect.objectContaining({ accountId: 'a1' }))
    expect(dbMocks.enqueueOnboardingSignup).toHaveBeenCalledWith(1, expect.objectContaining({ accountId: 'a2' }))
    expect(dbMocks.enqueueOnboardingSignup).not.toHaveBeenCalledWith(1, expect.objectContaining({ accountId: 'bad' }))
    expect(dbMocks.setOnboardingLastReconciledAt).toHaveBeenCalledWith(1, expect.any(Number))
  })

  // Regression guard: the id/username guard above doesn't cover
  // account.created_at, which feeds onboarding_signup_queue's other NOT
  // NULL column (account_created_at). A missing `account` object must not
  // throw (TypeError dereferencing account.created_at), and an unparseable
  // created_at must not bind NaN into a NOT NULL column (which better-sqlite3
  // rejects) — both would abort the rest of the page the same way the
  // id/username gap did. Falls back to "now", mirroring
  // enqueueOnboardingSignupFromWebhook's existing Number.isFinite fallback.
  // Regression guard: a missing/unparseable account.created_at must not
  // throw (a TypeError dereferencing account.created_at, or a NOT NULL
  // violation from binding NaN), the same failure mode the id/username
  // guard prevents for those fields. Skips rather than falling back to a
  // fabricated "now": once written, ON CONFLICT DO NOTHING means a bad
  // value would persist forever, since a later, correct reconciliation can
  // never update an existing row — retrying next tick is safer.
  it('skips accounts with a missing or unparseable account.created_at, without throwing or aborting the rest of the page', async () => {
    baseSetup()
    dbMocks.getInstanceSetting.mockReturnValue(null)
    mastodonMocks.mastodonFetch.mockResolvedValueOnce({
      data: [
        { id: 'no-account', username: 'no-account' },
        { id: 'bad-date', username: 'bad-date', account: { created_at: 'not-a-date' } },
        { id: 'a1', username: 'a1', account: { created_at: new Date().toISOString() } },
      ],
      next: null,
    })

    await expect(runOnboardingTick()).resolves.not.toThrow()

    expect(dbMocks.enqueueOnboardingSignup).not.toHaveBeenCalledWith(1, expect.objectContaining({ accountId: 'no-account' }))
    expect(dbMocks.enqueueOnboardingSignup).not.toHaveBeenCalledWith(1, expect.objectContaining({ accountId: 'bad-date' }))
    expect(dbMocks.enqueueOnboardingSignup).toHaveBeenCalledWith(1, expect.objectContaining({ accountId: 'a1' }))
  })

  it('stamps confirmed_at during reconciliation for accounts the bulk fetch reports confirmed', async () => {
    baseSetup()
    dbMocks.getInstanceSetting.mockReturnValue(null)
    mastodonMocks.mastodonFetch.mockResolvedValueOnce({
      data: [
        { id: 'yes', username: 'yes', confirmed: true, account: { created_at: new Date().toISOString() } },
        { id: 'no', username: 'no', confirmed: false, account: { created_at: new Date().toISOString() } },
      ],
      next: null,
    })

    await runOnboardingTick()

    expect(dbMocks.setSignupConfirmedAtByAccount).toHaveBeenCalledWith(1, 'yes', expect.any(Number))
    expect(dbMocks.setSignupConfirmedAtByAccount).not.toHaveBeenCalledWith(1, 'no', expect.any(Number))
  })

  it('walks multiple pages beyond the old 80-account ceiling, following the next-page cursor', async () => {
    baseSetup()
    dbMocks.getInstanceSetting.mockReturnValue(null)
    const recent = new Date().toISOString()
    const page1 = Array.from({ length: 80 }, (_, i) => ({ id: `p1-${i}`, username: `p1-${i}`, account: { created_at: recent } }))
    const page2 = Array.from({ length: 80 }, (_, i) => ({ id: `p2-${i}`, username: `p2-${i}`, account: { created_at: recent } }))
    mastodonMocks.mastodonFetch
      .mockResolvedValueOnce({ data: page1, next: 'https://example.social/api/v1/admin/accounts?page=2' })
      .mockResolvedValueOnce({ data: page2, next: null })

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledTimes(2)
    // 160 accounts across two pages, more than the old single-page 80 cap ever allowed.
    expect(dbMocks.enqueueOnboardingSignup).toHaveBeenCalledTimes(160)
    expect(dbMocks.enqueueOnboardingSignup).toHaveBeenCalledWith(1, expect.objectContaining({ accountId: 'p2-79', discoveredVia: 'reconciliation' }))
  })

  it('stops paginating as soon as an account falls outside the lookback window', async () => {
    baseSetup()
    dbMocks.getInstanceSetting.mockReturnValue(null)
    const recent = new Date().toISOString()
    const tooOld = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString()
    mastodonMocks.mastodonFetch.mockResolvedValueOnce({
      data: [
        { id: 'new-1', username: 'new-1', account: { created_at: recent } },
        { id: 'too-old', username: 'too-old', account: { created_at: tooOld } },
      ],
      next: 'https://example.social/api/v1/admin/accounts?page=2',
    })

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledTimes(1)
    expect(dbMocks.enqueueOnboardingSignup).toHaveBeenCalledTimes(1)
    expect(dbMocks.enqueueOnboardingSignup).toHaveBeenCalledWith(1, expect.objectContaining({ accountId: 'new-1' }))
  })

  it('skips reconciliation when a webhook is configured and the last reconciliation was recent', async () => {
    baseSetup()
    dbMocks.getInstanceSetting.mockReturnValue('a-secret')
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, preferred_token_id: null, last_reconciled_at: nowSeconds() })

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).not.toHaveBeenCalled()
    expect(dbMocks.enqueueOnboardingSignup).not.toHaveBeenCalled()
  })

  it('runs reconciliation as an hourly backstop once stale, even with a webhook configured', async () => {
    baseSetup()
    dbMocks.getInstanceSetting.mockReturnValue('a-secret')
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, preferred_token_id: null, last_reconciled_at: nowSeconds() - 3700 })
    mastodonMocks.mastodonFetch.mockResolvedValueOnce({ data: [], next: null })

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalled()
    expect(dbMocks.setOnboardingLastReconciledAt).toHaveBeenCalled()
  })

  it('treats a never-reconciled instance as stale regardless of webhook status', async () => {
    baseSetup()
    dbMocks.getInstanceSetting.mockReturnValue('a-secret')
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, preferred_token_id: null, last_reconciled_at: null })
    mastodonMocks.mastodonFetch.mockResolvedValueOnce({ data: [], next: null })

    await runOnboardingTick()

    expect(mastodonMocks.mastodonFetch).toHaveBeenCalled()
  })

  it('stops (without throwing) when reconciliation hits a rate limit, and does not update last_reconciled_at', async () => {
    baseSetup()
    dbMocks.getInstanceSetting.mockReturnValue(null)
    mastodonMocks.mastodonFetch.mockRejectedValueOnce(new RateLimitError(null))

    await expect(runOnboardingTick()).resolves.toBeUndefined()

    expect(dbMocks.setOnboardingLastReconciledAt).not.toHaveBeenCalled()
  })
})

describe('runOnboardingTick — pacing and rate limits', () => {
  function tickSetup() {
    dbMocks.getInstancesWithEnabledOnboardingPosts.mockReturnValue([{ instanceId: 1, maxDelayMinutes: 0 }])
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    mastodonMocks.getRateLimitForToken.mockReturnValue({ limit: 300, remaining: 300, reset: '' })
    dbMocks.claimOnboardingSend.mockReturnValue(42)
  }

  it('holds an account\'s second post back once the hourly cap is reached', async () => {
    tickSetup()
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ id: 1 }), makePost({ id: 2 })])
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, preferred_token_id: null, last_reconciled_at: nowSeconds(), max_posts_per_hour: 1 })

    await runOnboardingTick()

    expect(mastodonMocks.postStatus).toHaveBeenCalledTimes(1)
    expect(dbMocks.claimOnboardingSend).toHaveBeenCalledTimes(1)
  })

  it('counts sends from the trailing hour against the cap', async () => {
    tickSetup()
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getOnboardingConfig.mockReturnValue({ enabled: true, preferred_token_id: null, last_reconciled_at: nowSeconds(), max_posts_per_hour: 5 })
    dbMocks.countOnboardingSendsSince.mockReturnValue(5)

    await runOnboardingTick()

    expect(mastodonMocks.postStatus).not.toHaveBeenCalled()
  })

  it.each([
    ['fetching an account', () => mastodonMocks.mastodonFetch.mockRejectedValueOnce(new RateLimitError(null)), /mid-cycle/],
    ['sending a post', () => mastodonMocks.postStatus.mockRejectedValueOnce(new RateLimitError(null)), /mid-send/],
  ])('pauses the cycle and says why when rate-limited while %s', async (_label, arrange, warning) => {
    tickSetup()
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost()])
    dbMocks.getSignupQueueForInstance.mockReturnValue([
      makeQueueEntry({ id: 1, account_id: 'a0' }), makeQueueEntry({ id: 2, account_id: 'a1' }),
    ])
    arrange()
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    await runOnboardingTick()

    expect(dbMocks.setOnboardingBudgetWarning).toHaveBeenCalledWith(1, expect.stringMatching(warning))
    // The second account waits for the next cycle.
    expect(mastodonMocks.mastodonFetch).toHaveBeenCalledTimes(1)
  })

  it('pauses before sending anything when rate-limited resolving a quoted post', async () => {
    tickSetup()
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ post_type: 'quote', quote_status_url: 'https://example.social/@a/1' })])
    mastodonMocks.resolveStatusIdFromUrl.mockRejectedValueOnce(new RateLimitError(null))
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    await runOnboardingTick()

    expect(dbMocks.setOnboardingBudgetWarning).toHaveBeenCalledWith(1, expect.stringMatching(/paused for this cycle/))
    expect(mastodonMocks.postStatus).not.toHaveBeenCalled()
  })
})

describe('onboardAccountNow', () => {
  let onboardAccountNow: typeof import('./onboarding-scanner.js').onboardAccountNow
  beforeEach(async () => {
    ({ onboardAccountNow } = await import('./onboarding-scanner.js'))
    dbMocks.getOnboardingToken.mockReturnValue(TOKEN)
    dbMocks.getInstanceById.mockReturnValue(INSTANCE)
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ delay_minutes: 600 })])
    dbMocks.claimOnboardingSend.mockReturnValue(42)
  })

  it('sends every eligible post at once, ignoring delays', async () => {
    const result = await onboardAccountNow('1','acct-1')
    expect(result).toEqual({ ok: true, sent: 1, skipReason: null })
    expect(mastodonMocks.postStatus).toHaveBeenCalledWith(INSTANCE.instance_url, 'tok', 'Welcome, @alice!', 'unlisted', expect.any(String), [], undefined)
    expect(dbMocks.deleteOnboardingSendsForAccount).not.toHaveBeenCalled()
  })

  it('clears earlier sends only when forced, so posts go out again', async () => {
    await onboardAccountNow('1','acct-1', { force: true })
    expect(dbMocks.deleteOnboardingSendsForAccount).toHaveBeenCalledWith('1', 'acct-1')
  })

  it('reports a rate limit hit while resolving a quote, rather than skipping the quote post', async () => {
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ post_type: 'quote', quote_status_url: 'https://x.test/@a/1' })])
    mastodonMocks.resolveStatusIdFromUrl.mockRejectedValue(new RateLimitError(null))
    const result = await onboardAccountNow('1','acct-1', { force: true })
    expect(result).toEqual({ ok: false, sent: 0, skipReason: null, error: 'Rate limited; try again shortly.' })
    expect(mastodonMocks.postStatus).not.toHaveBeenCalled()
    expect(dbMocks.deleteOnboardingSendsForAccount).not.toHaveBeenCalled()
  })

  it.each([
    ['the operator turned automated posting off', () => scannerStateMocks.isScannerGloballyDisabled.mockReturnValue(true), 'Automated posting is disabled by the operator.'],
    ['no sending account is set', () => dbMocks.getOnboardingToken.mockReturnValue(null), 'No sending account is configured.'],
    ['the instance is gone', () => dbMocks.getInstanceById.mockReturnValue(undefined), 'Instance not found.'],
    ['no post is enabled', () => dbMocks.getEnabledOnboardingPosts.mockReturnValue([]), 'No enabled onboarding posts to send.'],
  ])('refuses when %s', async (_label, arrange, error) => {
    arrange()
    expect(await onboardAccountNow('1','acct-1')).toEqual({ ok: false, sent: 0, skipReason: null, error })
    expect(mastodonMocks.postStatus).not.toHaveBeenCalled()
  })

  it.each([
    ['remote', { domain: 'elsewhere.social' }, 'suspended, silenced, frozen, or remote'],
    ['suspended', { suspended: true }, 'suspended, silenced, frozen, or remote'],
    ['silenced', { silenced: true }, 'suspended, silenced, frozen, or remote'],
    ['frozen', { disabled: true }, 'suspended, silenced, frozen, or remote'],
    ['unapproved', { approved: false }, 'not yet approved and confirmed'],
    ['unconfirmed', { confirmed: false }, 'not yet approved and confirmed'],
  ])('never posts to a %s account', async (_label, state, error) => {
    mastodonMocks.mastodonFetch.mockResolvedValue({ data: makeAccount(state), next: null })
    const result = await onboardAccountNow('1','acct-1', { force: true })
    expect(result).toMatchObject({ ok: false, sent: 0, error: expect.stringContaining(error) })
    expect(mastodonMocks.postStatus).not.toHaveBeenCalled()
    expect(dbMocks.deleteOnboardingSendsForAccount).not.toHaveBeenCalled()
  })

  it.each([
    [new MastodonHttpError('GET', '/x', 404), 'The account no longer exists.'],
    [new RateLimitError(null), 'Rate limited; try again shortly.'],
    [new Error('boom'), 'Could not fetch the account from Mastodon.'],
  ])('explains a failed account lookup (%s)', async (err, error) => {
    mastodonMocks.mastodonFetch.mockRejectedValue(err)
    expect(await onboardAccountNow('1','acct-1')).toEqual({ ok: false, sent: 0, skipReason: null, error })
  })

  it('reports a rate limit mid-send with how many went out', async () => {
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ id: 1 }), makePost({ id: 2 })])
    mastodonMocks.postStatus.mockResolvedValueOnce({ id: 's1', createdAt: 1, quoteAttached: null, url: 'u' })
      .mockRejectedValueOnce(new RateLimitError(null))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await onboardAccountNow('1','acct-1')).toMatchObject({ ok: false, sent: 1, error: expect.stringContaining('Rate limited mid-send') })
  })

  it('reports image posts held back when the account cannot upload images', async () => {
    dbMocks.getOnboardingToken.mockReturnValue({ ...TOKEN, scope: 'read write:statuses' })
    dbMocks.getEnabledOnboardingPosts.mockReturnValue([makePost({ id: 1 }), makePost({ id: 2, has_media: true })])
    const result = await onboardAccountNow('1','acct-1')
    expect(result).toMatchObject({ ok: true, sent: 1, skipReason: expect.stringContaining('upload images') })
  })
})
