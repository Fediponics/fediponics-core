import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

vi.mock('./scanner-mastodon.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./scanner-mastodon.js')>()
  return { ...actual, mastodonFetch: vi.fn(), mastodonRequest: vi.fn() }
})
vi.mock('./notifications/index.js', () => ({ notify: vi.fn() }))

async function freshModules() {
  vi.resetModules()
  const db = await import('./db/index.js')
  const mastodon = await import('./scanner-mastodon.js')
  const notifications = await import('./notifications/index.js')
  const sync = await import('./iftas-sync.js')
  return { db, mastodon, notifications, sync }
}

// Live domain_blocks/domain_allows fixture: mastodonFetch is called once per
// page per endpoint (blocks, then allows); both return a single page here.
function mockLiveState(mastodon: Awaited<ReturnType<typeof freshModules>>['mastodon'], blocks: Array<{ id: string; domain: string; severity: string; public_comment: string | null }>, allows: string[] = []) {
  vi.mocked(mastodon.mastodonFetch).mockImplementation(async (_url, _token, path) => {
    if (path.includes('domain_blocks')) return { data: blocks, next: null }
    if (path.includes('domain_allows')) return { data: allows.map((domain) => ({ domain })), next: null }
    throw new Error(`Unexpected path: ${path}`)
  })
}

// Seeds the *real* (unmocked) rate-limit tracking in scanner-mastodon.ts —
// getRateLimitForToken/RateLimitError are passed through as `actual` by the
// vi.mock above — the same way a real Mastodon response's X-RateLimit-*
// headers would, via the real recordRateLimitFromResponse.
function seedRateLimitRemaining(mastodon: Awaited<ReturnType<typeof freshModules>>['mastodon'], accessToken: string, remaining: number) {
  const headers: Record<string, string> = { 'x-ratelimit-limit': '300', 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-reset': new Date(Date.now() + 60_000).toISOString() }
  mastodon.recordRateLimitFromResponse({ headers: { get: (name: string) => headers[name] ?? null } }, accessToken)
}

describe('iftas-sync', () => {
  let db: Awaited<ReturnType<typeof freshModules>>['db']
  let mastodon: Awaited<ReturnType<typeof freshModules>>['mastodon']
  let notifications: Awaited<ReturnType<typeof freshModules>>['notifications']
  let sync: Awaited<ReturnType<typeof freshModules>>['sync']
  let instanceId: string

  beforeEach(async () => {
    // vi.mock's module namespace (and its vi.fn() call history) survives
    // vi.resetModules() — only the plain (non-mocked) modules actually get
    // re-executed — so mastodonRequest/mastodonFetch need an explicit reset
    // per test or call counts and mockResolvedValue leak across tests.
    vi.resetAllMocks()
    ;({ db, mastodon, notifications, sync } = await freshModules())
    const rawDb = db.default
    instanceId = globalThis.crypto.randomUUID()
    rawDb.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://test.social', 'cid', 'csecret')
    rawDb.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)'
    ).run(globalThis.crypto.randomUUID(), instanceId, 'access-token-value', 'Bearer', 'admin:read admin:write')
    db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: false })
  })

  const entry = (overrides: Partial<{
    domain: string; severity: string; reject_media: boolean; reject_reports: boolean
    public_comment: string | null; obfuscate: boolean
  }> = {}) => ({
    list_id: 'dni', domain: 'spam.example', severity: 'suspend', reject_media: false, reject_reports: false,
    public_comment: null, obfuscate: false, first_seen_at: 0, last_seen_at: 0, removed_at: null, ...overrides,
  })

  describe('applyNewIftasEntries', () => {
    // applyNewIftasEntries re-derives its actual work-list from the cache
    // (see syncIftasListForInstance) rather than trusting `added` directly —
    // so every test seeds the list cache first, exactly like a real refresh
    // (diffAndApplyIftasEntries) would before applyNewIftasEntries is called.

    it('queues a new domain for review when auto_apply is off', async () => {
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      await sync.applyNewIftasEntries('dni')
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ domain: 'spam.example', kind: 'new', status: 'pending', suggested_severity: 'suspend' })
      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
    })

    it('auto-applies and resolves the action when the subscription has auto_apply on', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      vi.mocked(mastodon.mastodonRequest).mockResolvedValue({ id: 'blk_1' })
      await sync.applyNewIftasEntries('dni')

      expect(mastodon.mastodonRequest).toHaveBeenCalledWith(
        'https://test.social', 'access-token-value', '/api/v1/admin/domain_blocks', 'POST',
        expect.objectContaining({ domain: 'spam.example', severity: 'suspend' }),
      )
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ status: 'applied', mastodon_block_id: 'blk_1' })
    })

    it.each(['com', 'social', 'test.social'])('never applies or queues %s (a TLD, or this server itself)', async (domain) => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry({ domain })])
      mockLiveState(mastodon, [])
      await sync.applyNewIftasEntries('dni')
      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
      expect(db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(0)
    })

    it('flags a conflict instead of applying when the domain is explicitly allowed', async () => {
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [], ['spam.example'])
      await sync.applyNewIftasEntries('dni')
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions[0].conflict_note).toMatch(/explicitly allowed/)
      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
    })

    it('skips a domain already blocked at an equal or higher severity', async () => {
      db.diffAndApplyIftasEntries('dni', [entry({ severity: 'silence' })])
      mockLiveState(mastodon, [{ id: 'blk_9', domain: 'spam.example', severity: 'suspend', public_comment: null }])
      await sync.applyNewIftasEntries('dni')
      expect(db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(0)
    })

    it('flags an upgrade conflict for a domain blocked at a lower severity, never auto-applying', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry({ severity: 'suspend' })])
      mockLiveState(mastodon, [{ id: 'blk_9', domain: 'spam.example', severity: 'silence', public_comment: null }])
      await sync.applyNewIftasEntries('dni')
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions[0].conflict_note).toMatch(/upgrading/)
      expect(actions[0].status).toBe('pending')
      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
    })

    it('merges a second subscribed list into an already-pending suggestion', async () => {
      db.setIftasSubscription(instanceId, 'aud', { enabled: true, autoApply: false })
      db.diffAndApplyIftasEntries('dni', [entry({ severity: 'silence' })])
      db.diffAndApplyIftasEntries('aud', [entry({ severity: 'suspend' })])
      mockLiveState(mastodon, [])
      await sync.applyNewIftasEntries('dni')
      await sync.applyNewIftasEntries('aud')
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0].list_ids).toEqual(['dni', 'aud'])
      expect(actions[0].suggested_severity).toBe('suspend')
    })

    it('merging in a higher-severity list also updates the comment; a lower-severity merge leaves it alone', async () => {
      db.setIftasSubscription(instanceId, 'aud', { enabled: true, autoApply: false })
      db.diffAndApplyIftasEntries('dni', [entry({ severity: 'suspend', public_comment: 'iftas:known-spammer' })])
      db.diffAndApplyIftasEntries('aud', [entry({ severity: 'silence', public_comment: 'iftas:low-risk' })])
      mockLiveState(mastodon, [])
      await sync.applyNewIftasEntries('dni')
      await sync.applyNewIftasEntries('aud')
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0].suggested_severity).toBe('suspend')
      expect(actions[0].suggested_public_comment).toBe('iftas:known-spammer')
    })

    it('dismisses a stale pending retraction instead of leaving two open actions when the domain reappears on the list', async () => {
      const applied = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })
      db.resolveIftasDomainAction(instanceId, applied.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      const retraction = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'retraction', suggestedSeverity: 'suspend', mastodonBlockId: 'blk_1' })

      // Domain reappears on a later refresh before the retraction was reviewed.
      db.diffAndApplyIftasEntries('dni', [entry({ severity: 'suspend' })])
      // The block was never actually removed (approval never happened).
      mockLiveState(mastodon, [{ id: 'blk_1', domain: 'spam.example', severity: 'suspend', public_comment: null }])
      await sync.applyNewIftasEntries('dni')

      expect(db.getIftasDomainActionById(instanceId, retraction.id)?.status).toBe('dismissed')
      // The block id must survive the dismiss (resolveIftasDomainAction
      // overwrites it unconditionally otherwise) so a subsequent "Remove
      // Block" on this now-dismissed retraction still has something to delete.
      expect(db.getIftasDomainActionById(instanceId, retraction.id)?.mastodon_block_id).toBe('blk_1')
      // Still sufficiently blocked at the same severity — no new pending action.
      expect(db.getIftasDomainActionsForInstance(instanceId, 'pending')).toHaveLength(0)
      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
    })

    it('applies a merged suggestion once the merging list has auto_apply on, even though the original list did not', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: false })
      db.setIftasSubscription(instanceId, 'aud', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry({ severity: 'silence' })])
      db.diffAndApplyIftasEntries('aud', [entry({ severity: 'suspend' })])
      mockLiveState(mastodon, [])
      vi.mocked(mastodon.mastodonRequest).mockResolvedValue({ id: 'blk_1' })

      await sync.applyNewIftasEntries('dni')
      await sync.applyNewIftasEntries('aud')

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ status: 'applied', mastodon_block_id: 'blk_1', applied_severity: 'suspend' })
    })

    it('retroactively applies an already-pending suggestion once its own list gets auto_apply turned on', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: false })
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      await sync.applyNewIftasEntries('dni')
      expect(db.getIftasDomainActionsForInstance(instanceId)[0].status).toBe('pending')

      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      vi.mocked(mastodon.mastodonRequest).mockResolvedValue({ id: 'blk_1' })
      await sync.applyNewIftasEntries('dni')

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ status: 'applied', mastodon_block_id: 'blk_1' })
    })

    it('never retroactively applies a suggestion that carries a conflict note', async () => {
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [], ['spam.example']) // explicitly allowed
      await sync.applyNewIftasEntries('dni')
      expect(db.getIftasDomainActionsForInstance(instanceId)[0].conflict_note).toMatch(/explicitly allowed/)

      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      await sync.applyNewIftasEntries('dni')

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0].status).toBe('pending')
      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
    })

    it('ignores a disabled subscription\'s stale auto_apply flag when re-evaluating a pending merge', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: false })
      // Simulates a domain that was merged in from 'aud' while it was still
      // enabled and auto_apply — list_ids still names it — but 'aud' has
      // since been disabled via a direct API call that didn't also clear
      // auto_apply (setIftasSubscription doesn't enforce that pairing itself,
      // only the shipped UI does).
      db.setIftasSubscription(instanceId, 'aud', { enabled: false, autoApply: true })
      db.createIftasDomainAction({ instanceId, listIds: ['dni', 'aud'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })

      db.diffAndApplyIftasEntries('dni', [entry({ severity: 'suspend' })])
      mockLiveState(mastodon, [])
      await sync.applyNewIftasEntries('dni') // re-evaluates the existing pending merge via the 'new' pending.kind branch

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0].status).toBe('pending')
      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
    })

    it('picks a domain back up on a later run instead of dropping it, if an earlier run never got to it', async () => {
      db.diffAndApplyIftasEntries('dni', [entry({ domain: 'a.example' }), entry({ domain: 'b.example' })])
      // Simulates a previous run that finished (and got approved) for
      // a.example but was interrupted (e.g. a rate-limit pause) before ever
      // reaching b.example — so b.example has no action row at all yet, the
      // same state a headroom-triggered `break` in processEntriesForInstance
      // would leave it in.
      const a = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'a.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, a.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })

      mockLiveState(mastodon, [])
      // Nothing about the list itself changed since a.example was applied —
      // applyNewIftasEntries is unconditional precisely so this still re-checks
      // the full backlog instead of trusting a (now nonexistent) "added" diff.
      await sync.applyNewIftasEntries('dni')

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(2)
      expect(actions.find((x) => x.domain === 'a.example')?.status).toBe('applied')
      expect(actions.find((x) => x.domain === 'b.example')?.status).toBe('pending')
    })
  })

  describe('skipping the live-state fetch when nothing in the batch needs it', () => {
    it('never fetches live domain state when every unresolved entry is just a pending merge candidate', async () => {
      db.setIftasSubscription(instanceId, 'aud', { enabled: true, autoApply: false })
      db.diffAndApplyIftasEntries('dni', [entry({ severity: 'silence' })])
      db.diffAndApplyIftasEntries('aud', [entry({ severity: 'suspend' })])
      mockLiveState(mastodon, [])
      await sync.applyNewIftasEntries('dni') // creates the pending action; needs live (genuinely new)
      expect(mastodon.mastodonFetch).toHaveBeenCalledTimes(2)
      vi.mocked(mastodon.mastodonFetch).mockClear()

      // Re-running 'dni' now finds spam.example already pending with a 'new'
      // kind — the merge branch in applyOneNewEntry, which never reads live
      // state — so this run must skip the live-state fetch entirely instead
      // of re-fetching Mastodon's full domain_blocks/domain_allows just to
      // re-confirm nothing changed. This is what stops a non-empty review
      // queue (the normal steady state) from forcing a full live fetch on
      // every 30-minute tick, not just genuinely new/stranded domains.
      await sync.applyNewIftasEntries('dni')
      expect(mastodon.mastodonFetch).not.toHaveBeenCalled()

      // The merge itself still happened via the cheap path.
      await sync.applyNewIftasEntries('aud')
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0].list_ids).toEqual(['dni', 'aud'])
    })

    it('still fetches live state for the whole batch when at least one entry is genuinely new, even if others are pending merges', async () => {
      db.diffAndApplyIftasEntries('dni', [entry({ domain: 'already-pending.example' })])
      mockLiveState(mastodon, [])
      await sync.applyNewIftasEntries('dni')
      vi.mocked(mastodon.mastodonFetch).mockClear()

      db.diffAndApplyIftasEntries('dni', [
        entry({ domain: 'already-pending.example' }),
        entry({ domain: 'brand-new.example' }),
      ])
      await sync.applyNewIftasEntries('dni')
      expect(mastodon.mastodonFetch).toHaveBeenCalledTimes(2)
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions.map((a) => a.domain).sort()).toEqual(['already-pending.example', 'brand-new.example'])
    })

    it('still fetches live state when the only unresolved entry is a pending retraction, not a pending new suggestion', async () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'retraction', mastodonBlockId: 'blk_1' })
      db.diffAndApplyIftasEntries('dni', [entry({ severity: 'suspend' })]) // domain reappeared on the list
      mockLiveState(mastodon, [{ id: 'blk_1', domain: 'spam.example', severity: 'suspend', public_comment: null }])

      await sync.applyNewIftasEntries('dni')

      expect(mastodon.mastodonFetch).toHaveBeenCalledTimes(2)
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions.find((a) => a.status === 'dismissed')).toMatchObject({ kind: 'retraction' })
    })
  })

  describe('Mastodon rate-limit headroom', () => {
    it('stops before processing anything once the token is low on remaining budget', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry({ domain: 'a.example' }), entry({ domain: 'b.example' })])
      mockLiveState(mastodon, [])
      seedRateLimitRemaining(mastodon, 'access-token-value', 5) // below the 20-request safety margin

      await sync.applyNewIftasEntries('dni')

      expect(db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(0)
      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
    })

    it('processes normally when there is still headroom', async () => {
      db.diffAndApplyIftasEntries('dni', [entry({ domain: 'a.example' })])
      mockLiveState(mastodon, [])
      seedRateLimitRemaining(mastodon, 'access-token-value', 250)

      await sync.applyNewIftasEntries('dni')

      expect(db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(1)
    })

    it('stops the rest of the run — leaving them unresolved, not failed — when Mastodon itself returns a 429 mid-run', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry({ domain: 'a.example' }), entry({ domain: 'b.example' })])
      mockLiveState(mastodon, [])
      vi.mocked(mastodon.mastodonRequest).mockRejectedValue(new mastodon.RateLimitError(null))

      await sync.applyNewIftasEntries('dni')

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      // a.example: created 'pending' before the throw, never resolved to 'applied'.
      // b.example: the loop broke before ever reaching it — no row at all.
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ domain: 'a.example', status: 'pending' })
    })

    it('records a rate-limit pause signal when stopped for low headroom', async () => {
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      seedRateLimitRemaining(mastodon, 'access-token-value', 5)

      await sync.applyNewIftasEntries('dni')

      expect(db.getIftasRateLimitPausedAt(instanceId)).not.toBeNull()
    })

    it('records the pause signal when Mastodon itself returns a 429 mid-run', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      vi.mocked(mastodon.mastodonRequest).mockRejectedValue(new mastodon.RateLimitError(null))

      await sync.applyNewIftasEntries('dni')

      expect(db.getIftasRateLimitPausedAt(instanceId)).not.toBeNull()
    })

    it('clears a stale pause signal once a run completes without needing to pause', async () => {
      db.recordIftasRateLimitPause(instanceId)
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      seedRateLimitRemaining(mastodon, 'access-token-value', 250)

      await sync.applyNewIftasEntries('dni')

      expect(db.getIftasRateLimitPausedAt(instanceId)).toBeNull()
    })

    it('does not record a pause signal for an unrelated failure', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      vi.mocked(mastodon.mastodonRequest).mockRejectedValue(new Error('boom'))

      await sync.applyNewIftasEntries('dni')

      expect(db.getIftasRateLimitPausedAt(instanceId)).toBeNull()
    })
  })

  describe('a token that lacks (or lost) admin:write', () => {
    it('never calls Mastodon to auto-apply when the pinned token itself has no admin:write scope, and still queues for review', async () => {
      db.default.prepare("UPDATE tokens SET scope = 'admin:read' WHERE instance_id = ?").run(instanceId)
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])

      await sync.applyNewIftasEntries('dni')

      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ domain: 'spam.example', status: 'pending' })
      expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'iftas_sync_error', message: expect.stringMatching(/admin:write/) }))
    })

    it('stops the run after the first 403 instead of retrying every remaining entry, and notifies once', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry({ domain: 'a.example' }), entry({ domain: 'b.example' })])
      mockLiveState(mastodon, [])
      vi.mocked(mastodon.mastodonRequest).mockRejectedValue(new mastodon.MastodonHttpError('POST', '/api/v1/admin/domain_blocks', 403, 'insufficient scope'))

      await sync.applyNewIftasEntries('dni')

      // a.example: pending, with the 403 recorded as its last_error.
      // b.example: the loop broke before ever reaching it — no row at all.
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ domain: 'a.example', status: 'pending' })
      expect(actions[0].last_error).toMatch(/403/)
      expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'iftas_sync_error' }))
    })
  })

  describe('recovering from a duplicate-block 422 (e.g. the process died between Mastodon accepting the POST and us recording it)', () => {
    it('resolves the action as applied using the existing block Mastodon reports, instead of leaving it stuck retrying', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      const body = JSON.stringify({
        error: 'spam.example is already blocked',
        existing_domain_block: { id: 'blk_existing', domain: 'spam.example', severity: 'suspend', public_comment: 'iftas:spam' },
      })
      vi.mocked(mastodon.mastodonRequest).mockRejectedValue(new mastodon.MastodonHttpError('POST', '/api/v1/admin/domain_blocks', 422, body))

      await sync.applyNewIftasEntries('dni')

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ status: 'applied', mastodon_block_id: 'blk_existing', applied_severity: 'suspend' })
    })

    it('flags a conflict instead of silently accepting a weaker existing block (e.g. one outside the pagination cap)', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry({ severity: 'suspend' })])
      mockLiveState(mastodon, []) // the existing block is NOT in the live-state page(s) fetched
      const body = JSON.stringify({
        error: 'spam.example is already blocked',
        existing_domain_block: { id: 'blk_existing', domain: 'spam.example', severity: 'silence', public_comment: null },
      })
      vi.mocked(mastodon.mastodonRequest).mockRejectedValue(new mastodon.MastodonHttpError('POST', '/api/v1/admin/domain_blocks', 422, body))

      await sync.applyNewIftasEntries('dni')

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0].status).toBe('pending')
      expect(actions[0].conflict_note).toMatch(/upgrading/)
    })

    it('leaves the action pending (does not throw a parse error) when the 422 body is not the expected shape', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      vi.mocked(mastodon.mastodonRequest).mockRejectedValue(new mastodon.MastodonHttpError('POST', '/api/v1/admin/domain_blocks', 422, 'not json'))

      await sync.applyNewIftasEntries('dni')

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0].status).toBe('pending')
    })

    it('does not apply this recovery to unrelated error statuses, and records the failure reason on the row', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      vi.mocked(mastodon.mastodonRequest).mockRejectedValue(new mastodon.MastodonHttpError('POST', '/api/v1/admin/domain_blocks', 500, 'server error'))

      await sync.applyNewIftasEntries('dni')

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1)
      expect(actions[0].status).toBe('pending')
      // So the review queue can show *why* it's stuck instead of looking
      // identical to a domain that simply hasn't been reviewed yet.
      expect(actions[0].last_error).toContain('500')
    })

    it('does not record last_error for a rate-limit pause — it is not a problem with this specific domain', async () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      vi.mocked(mastodon.mastodonRequest).mockRejectedValue(new mastodon.RateLimitError(null))

      await sync.applyNewIftasEntries('dni')

      expect(db.getIftasDomainActionsForInstance(instanceId)[0].last_error).toBeNull()
    })
  })

  describe('notifying the affected instance when sync itself is broken', () => {
    it('notifies once when the live domain state fetch fails', async () => {
      db.diffAndApplyIftasEntries('dni', [entry()])
      vi.mocked(mastodon.mastodonFetch).mockRejectedValue(new Error('401 Unauthorized'))

      await sync.applyNewIftasEntries('dni')

      expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'iftas_sync_error', instanceId, instanceUrl: 'https://test.social', listId: 'dni', message: '401 Unauthorized',
      }))
    })

    it('notifies when the instance has no usable token, not just on a fetch failure', async () => {
      db.diffAndApplyIftasEntries('dni', [entry()])
      db.default.prepare('DELETE FROM tokens WHERE instance_id = ?').run(instanceId)

      await sync.applyNewIftasEntries('dni')

      expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'iftas_sync_error', instanceId, instanceUrl: 'https://test.social', listId: 'dni',
      }))
      expect(mastodon.mastodonFetch).not.toHaveBeenCalled()
    })

    it('does not notify again within the cooldown for a second failure', async () => {
      db.diffAndApplyIftasEntries('dni', [entry()])
      db.diffAndApplyIftasEntries('aud', [entry({ domain: 'other.example' })])
      db.setIftasSubscription(instanceId, 'aud', { enabled: true, autoApply: false })
      vi.mocked(mastodon.mastodonFetch).mockRejectedValue(new Error('401 Unauthorized'))

      await sync.applyNewIftasEntries('dni')
      await sync.applyNewIftasEntries('aud')

      expect(notifications.notify).toHaveBeenCalledTimes(1)
    })

    it('does not notify when the fetch succeeds', async () => {
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      await sync.applyNewIftasEntries('dni')
      expect(notifications.notify).not.toHaveBeenCalled()
    })
  })

  describe('backfillIftasSubscription', () => {
    it('queues every currently-active entry for a list, not just ones added in the latest diff', async () => {
      db.diffAndApplyIftasEntries('dni', [
        entry({ domain: 'old-a.example' }),
        entry({ domain: 'old-b.example' }),
      ])
      mockLiveState(mastodon, [])

      await sync.backfillIftasSubscription(instanceId, 'dni')

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions.map((a) => a.domain).sort()).toEqual(['old-a.example', 'old-b.example'])
      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
    })

    it('is a no-op when the list has no active entries yet', async () => {
      mockLiveState(mastodon, [])
      await sync.backfillIftasSubscription(instanceId, 'dni')
      expect(db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(0)
      expect(mastodon.mastodonFetch).not.toHaveBeenCalled()
    })

    it('still applies the same conflict rules as a normal refresh', async () => {
      db.diffAndApplyIftasEntries('dni', [entry({ domain: 'already-allowed.example' })])
      mockLiveState(mastodon, [], ['already-allowed.example'])
      await sync.backfillIftasSubscription(instanceId, 'dni')
      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions[0].conflict_note).toMatch(/explicitly allowed/)
    })
  })

  // Exercised via syncAndRetractIftasList, not the old applyIftasRetractions
  // wrapper (removed as dead code — nothing in production called it once
  // iftas-tick.ts moved to the combined function). Every test here passes no
  // cached list entries, so syncAndRetractIftasList's own new-entry handling
  // stays a no-op and only the retraction path this block actually tests runs.
  describe('retraction handling (via syncAndRetractIftasList)', () => {
    it('does not suggest removal when the domain dropped off one subscribed list but is still active on another', async () => {
      db.setIftasSubscription(instanceId, 'aud', { enabled: true, autoApply: false })
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      // spam.example is still active on 'aud' even though it just dropped off 'dni'.
      db.diffAndApplyIftasEntries('aud', [entry()])
      mockLiveState(mastodon, [{ id: 'blk_1', domain: 'spam.example', severity: 'suspend', public_comment: null }])

      await sync.syncAndRetractIftasList('dni', [entry()])

      const actions = db.getIftasDomainActionsForInstance(instanceId)
      expect(actions).toHaveLength(1) // still just the original 'applied' row — no retraction was raised
      expect(actions[0].status).toBe('applied')
    })

    it('does suggest removal once the domain has dropped off every subscribed list, not just the one just refreshed', async () => {
      db.setIftasSubscription(instanceId, 'aud', { enabled: true, autoApply: false })
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      // 'aud' never had this domain (or has already dropped it too) — nothing active anywhere else.
      mockLiveState(mastodon, [{ id: 'blk_1', domain: 'spam.example', severity: 'suspend', public_comment: null }])

      await sync.syncAndRetractIftasList('dni', [entry()])

      const actions = db.getIftasDomainActionsForInstance(instanceId, 'pending')
      expect(actions).toHaveLength(1)
      expect(actions[0].kind).toBe('retraction')
    })

    it('does suggest removal when the domain is still active on another list the instance has since unsubscribed from', async () => {
      db.setIftasSubscription(instanceId, 'aud', { enabled: false, autoApply: false })
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      // Still active on 'aud', but the instance disabled that subscription —
      // a list it no longer subscribes to shouldn't keep a retraction from
      // ever being suggested.
      db.diffAndApplyIftasEntries('aud', [entry()])
      mockLiveState(mastodon, [{ id: 'blk_1', domain: 'spam.example', severity: 'suspend', public_comment: null }])

      await sync.syncAndRetractIftasList('dni', [entry()])

      const actions = db.getIftasDomainActionsForInstance(instanceId, 'pending')
      expect(actions).toHaveLength(1)
      expect(actions[0].kind).toBe('retraction')
    })

    it('ignores a retraction for a domain masto-admin never applied', async () => {
      mockLiveState(mastodon, [])
      await sync.syncAndRetractIftasList('dni', [entry()])
      expect(db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(0)
    })

    it('notifies the instance when it cannot fetch live domain state to check retractions', async () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      vi.mocked(mastodon.mastodonFetch).mockRejectedValue(new Error('instance unreachable'))

      await sync.syncAndRetractIftasList('dni', [entry()])

      expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'iftas_sync_error', instanceId, listId: 'dni', message: 'instance unreachable',
      }))
    })

    it('queues the retraction for retry instead of losing it when the live-state fetch fails', async () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      vi.mocked(mastodon.mastodonFetch).mockRejectedValue(new Error('instance unreachable'))

      await sync.syncAndRetractIftasList('dni', [entry()])

      expect(db.getPendingIftasRetractionDomains('dni', instanceId)).toEqual(['spam.example'])
      // Not raised this run — that's the whole point of queuing it instead.
      expect(db.getIftasDomainActionsForInstance(instanceId, 'pending')).toHaveLength(0)
    })

    it('raises a clean retraction when the live block still matches what was applied', async () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      mockLiveState(mastodon, [{ id: 'blk_1', domain: 'spam.example', severity: 'suspend', public_comment: null }])

      await sync.syncAndRetractIftasList('dni', [entry({ severity: 'suspend' })])
      const actions = db.getIftasDomainActionsForInstance(instanceId, 'pending')
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ kind: 'retraction', conflict_note: null, mastodon_block_id: 'blk_1' })
    })

    it('flags "modified since import" when the live block no longer matches', async () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      mockLiveState(mastodon, [{ id: 'blk_1', domain: 'spam.example', severity: 'silence', public_comment: 'admin edited this' }])

      await sync.syncAndRetractIftasList('dni', [entry({ severity: 'suspend' })])
      const actions = db.getIftasDomainActionsForInstance(instanceId, 'pending')
      expect(actions[0].conflict_note).toMatch(/Modified since import/)
    })

    it('never removes the live block itself, regardless of match', async () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      mockLiveState(mastodon, [{ id: 'blk_1', domain: 'spam.example', severity: 'suspend', public_comment: null }])
      await sync.syncAndRetractIftasList('dni', [entry({ severity: 'suspend' })])
      expect(mastodon.mastodonRequest).not.toHaveBeenCalled()
    })
  })

  describe('syncAndRetractIftasList', () => {
    it('fetches live domain state only once per instance, even with both new entries and a retraction to process', async () => {
      db.diffAndApplyIftasEntries('dni', [entry({ domain: 'new.example' })])
      const applied = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'gone.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, applied.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      mockLiveState(mastodon, [{ id: 'blk_1', domain: 'gone.example', severity: 'suspend', public_comment: null }])

      await sync.syncAndRetractIftasList('dni', [entry({ domain: 'gone.example', severity: 'suspend' })])

      // fetchAllPages calls mastodonFetch once per page per endpoint (blocks,
      // allows); one page each = 2 calls for a single fetch. A separate fetch
      // for new-entries and another for retractions would show up as 4.
      expect(mastodon.mastodonFetch).toHaveBeenCalledTimes(2)

      const actions = db.getIftasDomainActionsForInstance(instanceId, 'pending')
      expect(actions.find((a) => a.domain === 'new.example')).toMatchObject({ kind: 'new' })
      expect(actions.find((a) => a.domain === 'gone.example')).toMatchObject({ kind: 'retraction' })
    })

    it('skips an instance with nothing to do, without fetching live state', async () => {
      mockLiveState(mastodon, [])
      await sync.syncAndRetractIftasList('dni', [])
      expect(mastodon.mastodonFetch).not.toHaveBeenCalled()
    })

    it('still processes new entries for an instance when there is no retraction diff', async () => {
      db.diffAndApplyIftasEntries('dni', [entry()])
      mockLiveState(mastodon, [])
      await sync.syncAndRetractIftasList('dni', [])
      expect(db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(1)
    })
  })

  describe('retryPendingIftasRetractions', () => {
    it('raises the retraction and clears the queue once the live-state fetch succeeds', async () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      db.diffAndApplyIftasEntries('dni', [entry()])
      // Simulate the failed run that stranded this domain: the entry is
      // already removed_at-stamped by the time a retry can run.
      db.diffAndApplyIftasEntries('dni', [])
      db.addPendingIftasRetractions('dni', instanceId, ['spam.example'])

      mockLiveState(mastodon, [{ id: 'blk_1', domain: 'spam.example', severity: 'suspend', public_comment: null }])
      await sync.retryPendingIftasRetractions('dni')

      const actions = db.getIftasDomainActionsForInstance(instanceId, 'pending')
      expect(actions).toHaveLength(1)
      expect(actions[0]).toMatchObject({ kind: 'retraction', mastodon_block_id: 'blk_1' })
      expect(db.getPendingIftasRetractionDomains('dni', instanceId)).toEqual([])
    })

    it('leaves the queue untouched when the live-state fetch fails again', async () => {
      db.addPendingIftasRetractions('dni', instanceId, ['spam.example'])
      vi.mocked(mastodon.mastodonFetch).mockRejectedValue(new Error('still unreachable'))

      await sync.retryPendingIftasRetractions('dni')

      expect(db.getPendingIftasRetractionDomains('dni', instanceId)).toEqual(['spam.example'])
    })

    it('drops a pending retraction for an instance that has since unsubscribed from the list', async () => {
      db.addPendingIftasRetractions('dni', instanceId, ['spam.example'])
      db.setIftasSubscription(instanceId, 'dni', { enabled: false, autoApply: false })

      await sync.retryPendingIftasRetractions('dni')

      expect(db.getPendingIftasRetractionDomains('dni', instanceId)).toEqual([])
      expect(mastodon.mastodonFetch).not.toHaveBeenCalled()
    })

    it('is a no-op when nothing is pending', async () => {
      await sync.retryPendingIftasRetractions('dni')
      expect(mastodon.mastodonFetch).not.toHaveBeenCalled()
    })
  })
})
