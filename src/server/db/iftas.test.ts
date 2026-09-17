import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('iftas db', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string

  beforeEach(async () => {
    db = await getDb()
    const rawDb = (await import('./index.js')).default
    instanceId = globalThis.crypto.randomUUID()
    rawDb.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://test.social', 'cid', 'csecret')
  })

  describe('diffAndApplyIftasEntries', () => {
    it('inserts new domains and reports them as added', () => {
      const { added, removed } = db.diffAndApplyIftasEntries('dni', [
        { domain: 'spam.example', severity: 'suspend', reject_media: true, reject_reports: false, public_comment: 'iftas:spam', obfuscate: true },
      ])
      expect(added).toHaveLength(1)
      expect(removed).toHaveLength(0)
      expect(db.getActiveIftasEntries('dni')).toHaveLength(1)
      expect(db.getActiveIftasEntries('dni')[0]).toMatchObject({ domain: 'spam.example', severity: 'suspend', reject_media: true, obfuscate: true })
    })

    it('does not re-report an already-seen domain as added, and updates its fields', () => {
      db.diffAndApplyIftasEntries('dni', [
        { domain: 'spam.example', severity: 'silence', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      const { added, removed } = db.diffAndApplyIftasEntries('dni', [
        { domain: 'spam.example', severity: 'suspend', reject_media: true, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      expect(added).toHaveLength(0)
      expect(removed).toHaveLength(0)
      expect(db.getActiveIftasEntries('dni')[0]).toMatchObject({ severity: 'suspend', reject_media: true })
    })

    it('marks a domain missing from the fresh set as removed, without deleting it', () => {
      db.diffAndApplyIftasEntries('dni', [
        { domain: 'spam.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      const { removed } = db.diffAndApplyIftasEntries('dni', [])
      expect(removed).toHaveLength(1)
      expect(removed[0].domain).toBe('spam.example')
      expect(db.getActiveIftasEntries('dni')).toHaveLength(0)
      expect(db.getIftasEntry('dni', 'spam.example')?.removed_at).not.toBeNull()
    })

    it('clears removed_at and re-reports as added if a retracted domain reappears', () => {
      db.diffAndApplyIftasEntries('dni', [
        { domain: 'spam.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      db.diffAndApplyIftasEntries('dni', [])
      const { added } = db.diffAndApplyIftasEntries('dni', [
        { domain: 'spam.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      expect(added).toHaveLength(1)
      expect(db.getIftasEntry('dni', 'spam.example')?.removed_at).toBeNull()
    })

    it('reports a domain duplicated within one fetch as added only once', () => {
      const { added } = db.diffAndApplyIftasEntries('dni', [
        { domain: 'spam.example', severity: 'silence', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
        { domain: 'spam.example', severity: 'suspend', reject_media: true, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      expect(added).toHaveLength(1)
      expect(db.getActiveIftasEntries('dni')).toHaveLength(1)
      // Last occurrence in the export wins, same as the upsert's own overwrite semantics.
      expect(db.getActiveIftasEntries('dni')[0]).toMatchObject({ severity: 'suspend', reject_media: true })
    })

    it('keeps separate lists independent', () => {
      db.diffAndApplyIftasEntries('dni', [
        { domain: 'a.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      db.diffAndApplyIftasEntries('aud', [
        { domain: 'b.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      expect(db.getActiveIftasEntries('dni').map((e) => e.domain)).toEqual(['a.example'])
      expect(db.getActiveIftasEntries('aud').map((e) => e.domain)).toEqual(['b.example'])
    })
  })

  describe('getIftasListStats', () => {
    it('reports entry count and last refresh from the log', () => {
      db.diffAndApplyIftasEntries('dni', [
        { domain: 'a.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      db.recordIftasRefresh('dni', 1, 0)
      const stats = db.getIftasListStats('dni')
      expect(stats.entryCount).toBe(1)
      expect(stats.lastFetchedAt).not.toBeNull()
      expect(stats.lastError).toBeNull()
    })

    it('surfaces the most recent error', () => {
      db.recordIftasRefresh('dni', 0, 0, 'network timeout')
      expect(db.getIftasListStats('dni').lastError).toBe('network timeout')
    })

    it('does not treat a failed attempt as a fetch, so it never has cached entries yet', () => {
      db.recordIftasRefresh('dni', 0, 0, 'network timeout')
      const stats = db.getIftasListStats('dni')
      // lastFetchedAt drives the due-check in iftas-tick.ts — a failure must
      // leave it null so the list stays "due" and retries on the next tick,
      // rather than being locked out for a full day with no cached data.
      expect(stats.lastFetchedAt).toBeNull()
      expect(stats.lastError).toBe('network timeout')
    })

    it('keeps lastFetchedAt pinned to the last success even if a later attempt failed', () => {
      db.recordIftasRefresh('dni', 1, 0)
      const successStats = db.getIftasListStats('dni')
      db.recordIftasRefresh('dni', 0, 0, 'network timeout')
      const afterFailureStats = db.getIftasListStats('dni')
      expect(afterFailureStats.lastFetchedAt).toBe(successStats.lastFetchedAt)
      expect(afterFailureStats.lastError).toBe('network timeout')
    })

    it('never accumulates more than the latest attempt and the latest success, no matter how many refreshes run', () => {
      db.recordIftasRefresh('dni', 1, 0)
      for (let i = 0; i < 10; i++) db.recordIftasRefresh('dni', 0, 0, 'network timeout')
      db.recordIftasRefresh('dni', 2, 0)
      db.recordIftasRefresh('dni', 0, 0, 'network timeout')

      const rows = db.default.prepare('SELECT * FROM iftas_list_refresh_log WHERE list_id = ?').all('dni')
      // The latest attempt (the last failure) and the latest success — two
      // distinct rows here since the most recent attempt itself failed.
      expect(rows).toHaveLength(2)
      const stats = db.getIftasListStats('dni')
      expect(stats.lastError).toBe('network timeout')
      expect(stats.entryCount).toBe(0) // diffAndApplyIftasEntries was never called in this test
    })
  })

  describe('subscriptions', () => {
    it('defaults to no subscriptions', () => {
      expect(db.getIftasSubscriptions(instanceId)).toEqual([])
    })

    it('upserts enabled/auto_apply and is idempotent', () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: false })
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: true })
      const subs = db.getIftasSubscriptions(instanceId)
      expect(subs).toHaveLength(1)
      expect(subs[0]).toMatchObject({ list_id: 'dni', enabled: true, auto_apply: true })
    })

    it('only lists enabled instances as subscribed', () => {
      db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: false })
      expect(db.getIftasSubscribedInstanceIds('dni')).toEqual([instanceId])
      db.setIftasSubscription(instanceId, 'dni', { enabled: false, autoApply: false })
      expect(db.getIftasSubscribedInstanceIds('dni')).toEqual([])
    })
  })

  describe('domain actions', () => {
    it('creates a pending action and finds it by domain', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })
      expect(action.status).toBe('pending')
      expect(db.getPendingIftasActionForDomain(instanceId, 'spam.example')?.id).toBe(action.id)
    })

    it('carries reject_media/reject_reports/obfuscate from the source entry so a manual approve can match auto-apply', () => {
      const action = db.createIftasDomainAction({
        instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend',
        rejectMedia: true, rejectReports: true, obfuscate: true,
      })
      expect(action).toMatchObject({ reject_media: true, reject_reports: true, obfuscate: true })
      const fetched = db.getIftasDomainActionById(instanceId, action.id)
      expect(fetched).toMatchObject({ reject_media: true, reject_reports: true, obfuscate: true })
    })

    it('defaults reject_media/reject_reports/obfuscate to false when not specified', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      expect(action).toMatchObject({ reject_media: false, reject_reports: false, obfuscate: false })
    })

    it('merges a second list into an existing pending action instead of duplicating', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'silence', suggestedPublicComment: 'iftas:low-risk' })
      db.mergeIftasPendingAction(instanceId, action.id, ['dni', 'aud'], 'suspend', 'iftas:known-spammer')
      const merged = db.getIftasDomainActionById(instanceId, action.id)
      expect(merged?.list_ids).toEqual(['dni', 'aud'])
      expect(merged?.suggested_severity).toBe('suspend')
      expect(merged?.suggested_public_comment).toBe('iftas:known-spammer')
      expect(db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(1)
    })

    it('resolving an action clears it from the pending lookup', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: 'admin', mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      expect(db.getPendingIftasActionForDomain(instanceId, 'spam.example')).toBeNull()
      const resolved = db.getIftasDomainActionById(instanceId, action.id)
      expect(resolved).toMatchObject({ status: 'applied', mastodon_block_id: 'blk_1', resolved_by: 'admin' })
      expect(db.getLatestAppliedIftasActionForDomain(instanceId, 'spam.example')?.id).toBe(action.id)
    })

    it('reopens a dismissed action back to pending, clearing resolved_at/resolved_by', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'dismissed', resolvedBy: 'admin' })
      db.reopenIftasDomainAction(instanceId, action.id)
      const reopened = db.getIftasDomainActionById(instanceId, action.id)
      expect(reopened).toMatchObject({ status: 'pending', resolved_at: null, resolved_by: null })
      expect(db.getPendingIftasActionForDomain(instanceId, 'spam.example')?.id).toBe(action.id)
    })

    it('does not reopen an applied action (only dismissed ones can be reopened)', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: 'admin', mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      db.reopenIftasDomainAction(instanceId, action.id)
      expect(db.getIftasDomainActionById(instanceId, action.id)?.status).toBe('applied')
    })

    it('degrades a corrupted list_ids value to an empty array instead of throwing', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.default.prepare('UPDATE iftas_domain_actions SET list_ids = ? WHERE id = ?').run('not valid json{', action.id)
      expect(() => db.getIftasDomainActionById(instanceId, action.id)).not.toThrow()
      expect(db.getIftasDomainActionById(instanceId, action.id)?.list_ids).toEqual([])
    })

    it('filters the instance queue by status', () => {
      const a = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'a.example', kind: 'new' })
      db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'b.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, a.id, { status: 'dismissed', resolvedBy: 'admin' })
      expect(db.getIftasDomainActionsForInstance(instanceId, 'pending')).toHaveLength(1)
      expect(db.getIftasDomainActionsForInstance(instanceId, 'dismissed')).toHaveLength(1)
      expect(db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(2)
    })

    it('flags a conflict on a still-pending action without resolving it', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })
      db.flagIftasActionConflict(instanceId, action.id, 'Already blocked at "silence" — this list recommends upgrading to "suspend".')
      const flagged = db.getIftasDomainActionById(instanceId, action.id)
      expect(flagged?.status).toBe('pending')
      expect(flagged?.conflict_note).toMatch(/upgrading/)
      expect(db.getPendingIftasActionForDomain(instanceId, 'spam.example')?.id).toBe(action.id)
    })

    it('caps getIftasDomainActionsForInstance at the given limit while reporting the true total', () => {
      for (let i = 0; i < 5; i++) {
        db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: `d${i}.example`, kind: 'new' })
      }
      expect(db.getIftasDomainActionsForInstance(instanceId, undefined, 2)).toHaveLength(2)
      expect(db.getIftasDomainActionsForInstance(instanceId, 'pending', 2)).toHaveLength(2)
      expect(db.getIftasDomainActionsCountForInstance(instanceId)).toBe(5)
      expect(db.getIftasDomainActionsCountForInstance(instanceId, 'pending')).toBe(5)
      expect(db.getIftasDomainActionsCountForInstance(instanceId, 'dismissed')).toBe(0)
    })

    it('records why an auto-apply attempt failed, surfaced on the pending row', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.recordIftasActionError(instanceId, action.id, 'Mastodon API error 500')
      expect(db.getIftasDomainActionById(instanceId, action.id)?.last_error).toBe('Mastodon API error 500')
    })

    it('clears last_error once the action is actually resolved', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      db.recordIftasActionError(instanceId, action.id, 'Mastodon API error 500')
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'applied', resolvedBy: 'admin', mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      expect(db.getIftasDomainActionById(instanceId, action.id)?.last_error).toBeNull()
    })
  })

  describe('getDomainsWithResolvedAction', () => {
    it('excludes a domain with no actions at all (nothing to filter yet)', () => {
      expect(db.getDomainsWithResolvedAction(instanceId, ['fresh.example'])).toEqual(new Set())
    })

    it('includes a domain whose only action was resolved', () => {
      const action = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'done.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, action.id, { status: 'dismissed', resolvedBy: 'admin' })
      expect(db.getDomainsWithResolvedAction(instanceId, ['done.example'])).toEqual(new Set(['done.example']))
    })

    it('excludes a domain that still has an open pending action', () => {
      db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'open.example', kind: 'new' })
      expect(db.getDomainsWithResolvedAction(instanceId, ['open.example'])).toEqual(new Set())
    })

    it('excludes a domain with a fresh pending retraction even though an older row for it was applied', () => {
      // This is the case a naive "any row is non-pending" check gets wrong:
      // the domain has both a historical 'applied' row and a newer 'pending'
      // one, and the pending one must win.
      const applied = db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'retracted.example', kind: 'new' })
      db.resolveIftasDomainAction(instanceId, applied.id, { status: 'applied', resolvedBy: null, mastodonBlockId: 'blk_1', appliedSeverity: 'suspend', appliedPublicComment: null })
      db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'retracted.example', kind: 'retraction', suggestedSeverity: 'suspend', mastodonBlockId: 'blk_1' })
      expect(db.getDomainsWithResolvedAction(instanceId, ['retracted.example'])).toEqual(new Set())
    })
  })

  describe('IFTAS sync error notification dedup', () => {
    it('allows notifying when there is no prior record', () => {
      expect(db.shouldNotifyIftasSyncError(instanceId)).toBe(true)
    })

    it('suppresses a second notification within the cooldown window', () => {
      db.markIftasSyncErrorNotified(instanceId)
      expect(db.shouldNotifyIftasSyncError(instanceId)).toBe(false)
    })

    it('tracks cooldown independently per instance', () => {
      const otherInstanceId = globalThis.crypto.randomUUID()
      db.default.prepare(
        'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
      ).run(otherInstanceId, 'https://other.social', 'cid', 'csecret')
      db.markIftasSyncErrorNotified(instanceId)
      expect(db.shouldNotifyIftasSyncError(otherInstanceId)).toBe(true)
    })

    it('allows notifying again once the cooldown has elapsed', () => {
      db.markIftasSyncErrorNotified(instanceId)
      const longAgo = Math.floor(Date.now() / 1000) - 25 * 60 * 60
      db.default.prepare('UPDATE iftas_sync_error_state SET last_notified_at = ? WHERE instance_id = ?').run(longAgo, instanceId)
      expect(db.shouldNotifyIftasSyncError(instanceId)).toBe(true)
    })
  })

  describe('IFTAS token pin', () => {
    // created_at defaults to unixepoch() (second resolution) — pass explicit,
    // distinct values so "most recently created" is deterministic in a fast test.
    function seedToken(createdAt: number, username = 'bot', scope = 'admin:read admin:write') {
      const tokenId = db.newId()
      db.default.prepare(
        'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(tokenId, instanceId, 'tok', 'Bearer', scope, username, createdAt)
      return tokenId
    }

    it('has no preference by default, falling back to the most recently created token', () => {
      expect(db.getIftasPreferredTokenId(instanceId)).toBeNull()
      seedToken(1000, 'first')
      const second = seedToken(2000, 'second')
      expect(db.getIftasEffectiveToken(instanceId)?.id).toBe(second)
    })

    it('uses the pinned token once set, independent of which was created last', () => {
      const first = seedToken(1000, 'first')
      seedToken(2000, 'second')
      db.setIftasPreferredToken(instanceId, first)
      expect(db.getIftasPreferredTokenId(instanceId)).toBe(first)
      expect(db.getIftasEffectiveToken(instanceId)?.id).toBe(first)
    })

    it('is independent of the bot scanner\'s own pin', () => {
      const scannerToken = seedToken(1000, 'scanner-bot')
      const iftasToken = seedToken(2000, 'iftas-bot')
      db.setScannerPreferredToken(instanceId, scannerToken)
      db.setIftasPreferredToken(instanceId, iftasToken)
      expect(db.getLatestTokenForInstance(instanceId)?.id).toBe(scannerToken)
      expect(db.getIftasEffectiveToken(instanceId)?.id).toBe(iftasToken)
    })

    it('rejects pinning a token id that does not exist for this instance (FK)', () => {
      expect(() => db.setIftasPreferredToken(instanceId, db.newId())).toThrow()
    })

    it('falls back to another token once the pinned one is deleted', () => {
      const pinned = seedToken(1000, 'pinned')
      const other = seedToken(2000, 'other')
      db.setIftasPreferredToken(instanceId, pinned)
      db.deleteToken(pinned)
      expect(db.getIftasPreferredTokenId(instanceId)).toBeNull()
      expect(db.getIftasEffectiveToken(instanceId)?.id).toBe(other)
    })
  })

  describe('IFTAS rate-limit pause signal', () => {
    it('is unset by default', () => {
      expect(db.getIftasRateLimitPausedAt(instanceId)).toBeNull()
    })

    it('records and clears', () => {
      db.recordIftasRateLimitPause(instanceId)
      expect(db.getIftasRateLimitPausedAt(instanceId)).not.toBeNull()
      db.clearIftasRateLimitPause(instanceId)
      expect(db.getIftasRateLimitPausedAt(instanceId)).toBeNull()
    })

    it('clearing when nothing was ever recorded is a harmless no-op', () => {
      expect(() => db.clearIftasRateLimitPause(instanceId)).not.toThrow()
      expect(db.getIftasRateLimitPausedAt(instanceId)).toBeNull()
    })

    it('does not disturb an existing token pin, and vice versa — they share iftas_instance_config', () => {
      const tokenId = db.newId()
      db.default.prepare(
        'INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)'
      ).run(tokenId, instanceId, 'tok', 'Bearer', 'admin:read admin:write')
      db.setIftasPreferredToken(instanceId, tokenId)

      db.recordIftasRateLimitPause(instanceId)
      expect(db.getIftasPreferredTokenId(instanceId)).toBe(tokenId)

      db.clearIftasRateLimitPause(instanceId)
      expect(db.getIftasPreferredTokenId(instanceId)).toBe(tokenId)
    })

    it('recording a pause before any token pin exists still works (row created fresh)', () => {
      db.recordIftasRateLimitPause(instanceId)
      expect(db.getIftasRateLimitPausedAt(instanceId)).not.toBeNull()
      expect(db.getIftasPreferredTokenId(instanceId)).toBeNull()
    })
  })

  describe('IFTAS pending retractions', () => {
    it('is empty by default', () => {
      expect(db.getPendingIftasRetractionInstanceIds('dni')).toEqual([])
      expect(db.getPendingIftasRetractionDomains('dni', instanceId)).toEqual([])
    })

    it('records and lists pending domains for an instance', () => {
      db.addPendingIftasRetractions('dni', instanceId, ['a.example', 'b.example'])
      expect(db.getPendingIftasRetractionInstanceIds('dni')).toEqual([instanceId])
      expect(db.getPendingIftasRetractionDomains('dni', instanceId).sort()).toEqual(['a.example', 'b.example'])
    })

    it('adding an already-pending domain again is a harmless no-op', () => {
      db.addPendingIftasRetractions('dni', instanceId, ['a.example'])
      expect(() => db.addPendingIftasRetractions('dni', instanceId, ['a.example'])).not.toThrow()
      expect(db.getPendingIftasRetractionDomains('dni', instanceId)).toEqual(['a.example'])
    })

    it('adding an empty domain list is a no-op', () => {
      db.addPendingIftasRetractions('dni', instanceId, [])
      expect(db.getPendingIftasRetractionInstanceIds('dni')).toEqual([])
    })

    it('clears only the given list/instance pair', () => {
      db.addPendingIftasRetractions('dni', instanceId, ['a.example'])
      db.addPendingIftasRetractions('aud', instanceId, ['a.example'])

      db.clearPendingIftasRetractions('dni', instanceId)

      expect(db.getPendingIftasRetractionDomains('dni', instanceId)).toEqual([])
      expect(db.getPendingIftasRetractionDomains('aud', instanceId)).toEqual(['a.example'])
    })

    it('clearing when nothing was ever recorded is a harmless no-op', () => {
      expect(() => db.clearPendingIftasRetractions('dni', instanceId)).not.toThrow()
    })
  })
})
