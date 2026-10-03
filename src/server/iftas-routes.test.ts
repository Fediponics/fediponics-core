import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'node:crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

vi.mock('./scanner-mastodon.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./scanner-mastodon.js')>()
  return { ...actual, mastodonRequest: vi.fn(), mastodonFetch: vi.fn().mockResolvedValue({ data: [], next: null }) }
})

async function loadApp() {
  vi.resetModules()
  vi.resetAllMocks()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  const mastodon = await import('./scanner-mastodon.js')
  const sse = await import('./scanner-sse.js')
  return { app: buildTestApp(), db, seedSession, mastodon, sse }
}

describe('IFTAS routes', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  describe('GET /api/iftas/subscriptions', () => {
    it('lists the full catalog with defaults for an unsubscribed instance', async () => {
      const { cookie } = await env.seedSession()
      const res = await request(env.app).get('/api/iftas/subscriptions').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.lists).toHaveLength(6)
      expect(res.body.lists.find((l: { id: string }) => l.id === 'dni')).toMatchObject({ enabled: false, auto_apply: false, entry_count: 0 })
      expect(res.body.rate_limited_at).toBeNull()
    })

    it('includes a docs URL for every list, so an admin can review what they\'re subscribing to', async () => {
      const { cookie } = await env.seedSession()
      const res = await request(env.app).get('/api/iftas/subscriptions').set('Cookie', cookie)
      for (const list of res.body.lists) {
        expect(typeof list.docs_url).toBe('string')
        expect(list.docs_url).toMatch(/^https:\/\/about\.iftas\.org\//)
      }
      // The 3 CARIAD severity tiers share IFTAS's one page for CARIAD.
      const cariad51 = res.body.lists.find((l: { id: string }) => l.id === 'cariad_51')
      const cariad66 = res.body.lists.find((l: { id: string }) => l.id === 'cariad_66')
      expect(cariad51.docs_url).toBe(cariad66.docs_url)
    })

    it('surfaces an in-progress rate-limit pause', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.recordIftasRateLimitPause(instanceId)
      const res = await request(env.app).get('/api/iftas/subscriptions').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.rate_limited_at).not.toBeNull()
    })
  })

  describe('GET/POST /api/iftas/token', () => {
    it('defaults to the latest token with no preference set', async () => {
      const { cookie, tokenId } = await env.seedSession()
      const res = await request(env.app).get('/api/iftas/token').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ current_token_id: tokenId, preferred_token_id: null })
      expect(res.body.available).toHaveLength(1)
    })

    it('pins a token and reflects it as current', async () => {
      const { cookie, instanceId, tokenId } = await env.seedSession()
      const otherTokenId = env.db.newId()
      env.db.default.prepare(
        'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(otherTokenId, instanceId, 'other-token', 'Bearer', 'admin:read admin:write', 'other', 999999999)

      const res = await request(env.app).post('/api/iftas/token').set('Cookie', cookie).set('x-requested-with', 'test').send({ token_id: otherTokenId })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ current_token_id: otherTokenId, preferred_token_id: otherTokenId })
      expect(env.db.getIftasPreferredTokenId(instanceId)).toBe(otherTokenId)
      expect(env.db.getLatestTokenForInstance(instanceId)?.id).toBe(tokenId) // scanner's own pin untouched
    })

    it('reverts to "latest" when passed null', async () => {
      const { cookie, instanceId, tokenId } = await env.seedSession()
      env.db.setIftasPreferredToken(instanceId, tokenId)
      const res = await request(env.app).post('/api/iftas/token').set('Cookie', cookie).set('x-requested-with', 'test').send({ token_id: null })
      expect(res.status).toBe(200)
      expect(res.body.preferred_token_id).toBeNull()
    })

    it('rejects a malformed token_id', async () => {
      const { cookie } = await env.seedSession()
      const res = await request(env.app).post('/api/iftas/token').set('Cookie', cookie).set('x-requested-with', 'test').send({ token_id: 42 })
      expect(res.status).toBe(400)
    })

    // Regression: pinning changes what isTokenInUseByAnyFeature considers
    // "in use," which the dashboard header's Sign-out indicator depends
    // on — an open tab was going stale until an unrelated scanner save.
    it('broadcasts an updated scanner_state with the new token_will_be_deleted_on_logout', async () => {
      const { cookie, instanceId, tokenId } = await env.seedSession({ scope: 'read admin:read' })
      const fakeRes = { write: vi.fn() } as unknown as Parameters<typeof env.sse.registerSseClient>[1]
      env.sse.registerSseClient(instanceId, fakeRes, tokenId)

      const res = await request(env.app).post('/api/iftas/token').set('Cookie', cookie).set('x-requested-with', 'test').send({ token_id: tokenId })
      expect(res.status).toBe(200)

      expect(fakeRes.write).toHaveBeenCalled()
      const lastCall = (fakeRes.write as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as string
      const payload = JSON.parse(lastCall.replace(/^data: /, ''))
      expect(payload._type).toBe('scanner_state')
      // Pinning the token for IFTAS counts as an explicit pin
      // (getProtectedTokenIdsForInstance reads iftas_instance_config's
      // preferred_token_id directly, independent of whether any list
      // subscription is actually enabled), so it's now "in use."
      expect(payload.token_will_be_deleted_on_logout).toBe(false)
    })
  })

  describe('PUT /api/iftas/subscriptions/:listId', () => {
    it('rejects an unknown list id', async () => {
      const { cookie } = await env.seedSession()
      const res = await request(env.app).put('/api/iftas/subscriptions/not-a-list').set('Cookie', cookie).set('x-requested-with', 'test').send({ enabled: true })
      expect(res.status).toBe(404)
    })

    it('persists the subscription', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const res = await request(env.app).put('/api/iftas/subscriptions/dni').set('Cookie', cookie).set('x-requested-with', 'test').send({ enabled: true, auto_apply: true })
      expect(res.status).toBe(200)
      expect(env.db.getIftasSubscriptions(instanceId)).toEqual([
        expect.objectContaining({ list_id: 'dni', enabled: true, auto_apply: true }),
      ])
    })

    // Regression: newly enabling a subscription changes what
    // isTokenInUseByAnyFeature considers "in use" (an active IFTAS
    // subscription makes the unpinned "latest" token count), which the
    // dashboard header's Sign-out indicator depends on.
    it('broadcasts an updated scanner_state when a subscription is newly enabled', async () => {
      const { cookie, instanceId, tokenId } = await env.seedSession({ scope: 'read admin:read' })
      const fakeRes = { write: vi.fn() } as unknown as Parameters<typeof env.sse.registerSseClient>[1]
      env.sse.registerSseClient(instanceId, fakeRes, tokenId)

      const res = await request(env.app).put('/api/iftas/subscriptions/dni').set('Cookie', cookie).set('x-requested-with', 'test').send({ enabled: true })
      expect(res.status).toBe(200)

      expect(fakeRes.write).toHaveBeenCalled()
      const lastCall = (fakeRes.write as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as string
      const payload = JSON.parse(lastCall.replace(/^data: /, ''))
      expect(payload._type).toBe('scanner_state')
      expect(payload.token_will_be_deleted_on_logout).toBe(false)
    })

    it('backfills already-known domains when a subscription is newly turned on', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.diffAndApplyIftasEntries('dni', [
        { domain: 'already-known.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      vi.mocked(env.mastodon.mastodonFetch).mockResolvedValue({ data: [], next: null })

      await request(env.app).put('/api/iftas/subscriptions/dni').set('Cookie', cookie).set('x-requested-with', 'test').send({ enabled: true })
      await vi.waitFor(() => {
        expect(env.db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(1)
      })
      expect(env.db.getIftasDomainActionsForInstance(instanceId)[0].domain).toBe('already-known.example')
    })

    it('does not re-sync when neither enabled nor auto_apply actually changed', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: false })
      env.db.diffAndApplyIftasEntries('dni', [
        { domain: 'already-known.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])

      await request(env.app).put('/api/iftas/subscriptions/dni').set('Cookie', cookie).set('x-requested-with', 'test').send({ enabled: true, auto_apply: false })
      expect(env.mastodon.mastodonFetch).not.toHaveBeenCalled()
      expect(env.db.getIftasDomainActionsForInstance(instanceId)).toHaveLength(0)
    })

    it('retroactively applies the existing backlog when auto_apply is turned on for an already-enabled subscription', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: false })
      env.db.diffAndApplyIftasEntries('dni', [
        { domain: 'already-known.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      const existing = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'already-known.example', kind: 'new', suggestedSeverity: 'suspend' })
      vi.mocked(env.mastodon.mastodonFetch).mockResolvedValue({ data: [], next: null })
      vi.mocked(env.mastodon.mastodonRequest).mockResolvedValue({ id: 'blk_1' })

      await request(env.app).put('/api/iftas/subscriptions/dni').set('Cookie', cookie).set('x-requested-with', 'test').send({ enabled: true, auto_apply: true })

      await vi.waitFor(() => {
        expect(env.db.getIftasDomainActionById(instanceId, existing.id)?.status).toBe('applied')
      })
      expect(env.mastodon.mastodonRequest).toHaveBeenCalledWith(
        'https://test.social', 'access-token-value', '/api/v1/admin/domain_blocks', 'POST',
        expect.objectContaining({ domain: 'already-known.example', severity: 'suspend' }),
      )
    })

    it('does not retroactively apply a backlog item flagged with a conflict, and skips the live-state fetch entirely to check', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.setIftasSubscription(instanceId, 'dni', { enabled: true, autoApply: false })
      env.db.diffAndApplyIftasEntries('dni', [
        { domain: 'already-allowed.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      ])
      const existing = env.db.createIftasDomainAction({
        instanceId, listIds: ['dni'], domain: 'already-allowed.example', kind: 'new', suggestedSeverity: 'suspend',
        conflictNote: 'This domain is explicitly allowed on this instance.',
      })
      vi.mocked(env.mastodon.mastodonFetch).mockResolvedValue({ data: [], next: null })
      // A conflict-flagged pending item can never auto-apply (see
      // applyOneNewEntry's `!pending.conflict_note` check), so it doesn't
      // need live Mastodon state to re-confirm that — the fire-and-forget
      // backfill this PUT triggers should skip the fetch, not just skip
      // acting on it. Waited for via the SSE broadcast every
      // processEntriesForInstance run ends with, since mastodonFetch
      // correctly never fires here to wait on instead.
      const fakeRes = { write: vi.fn() } as unknown as Parameters<typeof env.sse.registerSseClient>[1]
      env.sse.registerSseClient(instanceId, fakeRes, 'listener-tok')

      await request(env.app).put('/api/iftas/subscriptions/dni').set('Cookie', cookie).set('x-requested-with', 'test').send({ enabled: true, auto_apply: true })
      await vi.waitFor(() => {
        expect(fakeRes.write).toHaveBeenCalled()
      })
      expect(env.mastodon.mastodonFetch).not.toHaveBeenCalled()
      expect(env.db.getIftasDomainActionById(instanceId, existing.id)?.status).toBe('pending')
      expect(env.mastodon.mastodonRequest).not.toHaveBeenCalled()
    })
  })

  describe('POST /api/iftas/refresh/:listId', () => {
    it('is cooled down after a recent refresh', async () => {
      const { cookie } = await env.seedSession()
      env.db.recordIftasRefresh('dni', 0, 0)
      const res = await request(env.app).post('/api/iftas/refresh/dni').set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(429)
    })
  })

  describe('queue actions', () => {
    it('lists pending actions for the instance', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })
      const res = await request(env.app).get('/api/iftas/queue?status=pending').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.actions).toHaveLength(1)
      expect(res.body.total).toBe(1)
    })

    it('activity lists resolved actions newest first, skipping pending ones, other instances, and anything older than the window', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const mk = (domain: string, kind: 'new' | 'retraction' = 'new') => env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain, kind, suggestedSeverity: 'suspend' })
      const auto = mk('auto.example')
      const manual = mk('manual.example')
      const old = mk('old.example')
      mk('pending.example')
      env.db.resolveIftasDomainAction(instanceId, auto.id, { status: 'applied', resolvedBy: null })
      env.db.resolveIftasDomainAction(instanceId, manual.id, { status: 'dismissed', resolvedBy: 'admin' })
      env.db.resolveIftasDomainAction(instanceId, old.id, { status: 'applied', resolvedBy: null })
      const now = Math.floor(Date.now() / 1000)
      const setResolvedAt = env.db.default.prepare('UPDATE iftas_domain_actions SET resolved_at = ? WHERE id = ?')
      setResolvedAt.run(now - 60, auto.id)
      setResolvedAt.run(now - 10, manual.id)
      setResolvedAt.run(now - 120 * 24 * 60 * 60, old.id)

      const other = await env.seedSession({ instanceUrl: 'https://other.social' })
      const foreign = env.db.createIftasDomainAction({ instanceId: other.instanceId, listIds: ['dni'], domain: 'foreign.example', kind: 'new' })
      env.db.resolveIftasDomainAction(other.instanceId, foreign.id, { status: 'applied', resolvedBy: null })

      const res = await request(env.app).get('/api/iftas/activity').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.actions.map((a: { domain: string }) => a.domain)).toEqual(['manual.example', 'auto.example'])
      expect(res.body.actions[1]).toMatchObject({ status: 'applied', resolved_by: null })
      expect(res.body.total).toBe(2)
      expect(res.body.window_days).toBe(90)
    })

    it('rejects an unknown status filter with 400 instead of 500', async () => {
      const { cookie } = await env.seedSession()
      const res = await request(env.app).get('/api/iftas/queue?status=bogus').set('Cookie', cookie)
      expect(res.status).toBe(400)
    })

    it('rejects a repeated status query key (which Express parses as an array) with 400 instead of crashing', async () => {
      const { cookie } = await env.seedSession()
      const res = await request(env.app).get('/api/iftas/queue?status=pending&status=applied').set('Cookie', cookie)
      expect(res.status).toBe(400)
    })

    it('approve applies the block via Mastodon and resolves the action', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })
      vi.mocked(env.mastodon.mastodonRequest).mockResolvedValue({ id: 'blk_1' })

      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/approve`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(200)
      expect(env.mastodon.mastodonRequest).toHaveBeenCalledWith(
        'https://test.social', 'access-token-value', '/api/v1/admin/domain_blocks', 'POST',
        expect.objectContaining({ domain: 'spam.example', severity: 'suspend' }),
      )
      expect(env.db.getIftasDomainActionById(instanceId, action.id)).toMatchObject({ status: 'applied', mastodon_block_id: 'blk_1' })
    })

    it('approve sends reject_media/reject_reports/obfuscate the same way auto-apply would', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({
        instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend',
        rejectMedia: true, rejectReports: true, obfuscate: true,
      })
      vi.mocked(env.mastodon.mastodonRequest).mockResolvedValue({ id: 'blk_1' })

      await request(env.app).post(`/api/iftas/queue/${action.id}/approve`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(env.mastodon.mastodonRequest).toHaveBeenCalledWith(
        'https://test.social', 'access-token-value', '/api/v1/admin/domain_blocks', 'POST',
        expect.objectContaining({ reject_media: true, reject_reports: true, obfuscate: true }),
      )
    })

    it('approve recovers cleanly when the domain got blocked through another path first (duplicate-block 422)', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })
      const body = JSON.stringify({
        error: 'spam.example is already blocked',
        existing_domain_block: { id: 'blk_existing', domain: 'spam.example', severity: 'suspend', public_comment: null },
      })
      vi.mocked(env.mastodon.mastodonRequest).mockRejectedValue(new env.mastodon.MastodonHttpError('POST', '/api/v1/admin/domain_blocks', 422, body))

      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/approve`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(200)
      expect(env.db.getIftasDomainActionById(instanceId, action.id)).toMatchObject({ status: 'applied', mastodon_block_id: 'blk_existing', adopted_existing: true })
    })

    it('approve upgrades an existing weaker block via PUT for an "upgrade" conflict item, instead of reporting success while doing nothing', async () => {
      // Reproduces a real production bug: clicking Approve & Block on an
      // "Already blocked at silence, this list recommends upgrading to
      // suspend" item returned 200 (so the UI removed it optimistically),
      // but the action silently stayed pending with the same conflict note
      // — it reappeared on refresh. Root cause: tryRecoverDuplicateBlock's
      // 422 handling always just re-flagged the conflict, since Mastodon's
      // create endpoint can never upgrade an existing block; it needs a PUT
      // to the existing block's own id instead.
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({
        instanceId, listIds: ['aud'], domain: 'mstdn.gunma.jp', kind: 'new', suggestedSeverity: 'suspend',
        conflictNote: 'Already blocked at "silence" (this list recommends upgrading to "suspend").',
      })
      const body = JSON.stringify({
        error: 'mstdn.gunma.jp is already blocked',
        existing_domain_block: { id: 'blk_existing', domain: 'mstdn.gunma.jp', severity: 'silence', public_comment: null },
      })
      vi.mocked(env.mastodon.mastodonRequest)
        .mockRejectedValueOnce(new env.mastodon.MastodonHttpError('POST', '/api/v1/admin/domain_blocks', 422, body))
        .mockResolvedValueOnce({ id: 'blk_existing' })

      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/approve`).set('Cookie', cookie).set('x-requested-with', 'test')

      expect(res.status).toBe(200)
      expect(env.mastodon.mastodonRequest).toHaveBeenNthCalledWith(
        2, 'https://test.social', 'access-token-value', '/api/v1/admin/domain_blocks/blk_existing', 'PUT',
        expect.objectContaining({ severity: 'suspend' }),
      )
      expect(env.db.getIftasDomainActionById(instanceId, action.id)).toMatchObject({
        status: 'applied', mastodon_block_id: 'blk_existing', applied_severity: 'suspend',
      })
    })

    it('approve surfaces a 502 without silently succeeding if upgrading the existing weaker block via PUT itself fails', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })
      const body = JSON.stringify({
        existing_domain_block: { id: 'blk_existing', domain: 'spam.example', severity: 'silence', public_comment: null },
      })
      vi.mocked(env.mastodon.mastodonRequest)
        .mockRejectedValueOnce(new env.mastodon.MastodonHttpError('POST', '/api/v1/admin/domain_blocks', 422, body))
        .mockRejectedValueOnce(new Error('PUT failed'))

      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/approve`).set('Cookie', cookie).set('x-requested-with', 'test')

      expect(res.status).toBe(502)
      expect(env.db.getIftasDomainActionById(instanceId, action.id)?.status).toBe('pending')
    })

    it('approve refuses without calling Mastodon when the session token lacks admin:write', async () => {
      const { cookie, instanceId } = await env.seedSession({ scope: 'admin:read' })
      const action = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })

      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/approve`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(403)
      // Same shape mastodon-proxy.ts uses for a missing write scope: apiFetch
      // recognizes { error: 'elevation_required' } and offers to send the
      // admin to grant it, instead of just showing a dead-end error.
      expect(res.body).toEqual({ error: 'elevation_required', needed: 'admin:write' })
      expect(env.mastodon.mastodonRequest).not.toHaveBeenCalled()
      expect(env.db.getIftasDomainActionById(instanceId, action.id)?.status).toBe('pending')
    })

    it('approve surfaces a 502 without resolving the action if Mastodon rejects it', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new', suggestedSeverity: 'suspend' })
      vi.mocked(env.mastodon.mastodonRequest).mockRejectedValue(new Error('Mastodon API error 422'))

      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/approve`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(502)
      expect(env.db.getIftasDomainActionById(instanceId, action.id)?.status).toBe('pending')
    })

    it('dismiss resolves the action with no Mastodon call', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/dismiss`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(200)
      expect(env.mastodon.mastodonRequest).not.toHaveBeenCalled()
      expect(env.db.getIftasDomainActionById(instanceId, action.id)?.status).toBe('dismissed')
    })

    it('dismiss pushes the updated pending count to any subscribed SSE client for that instance', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      const fakeRes = { write: vi.fn() } as unknown as Parameters<typeof env.sse.registerSseClient>[1]
      env.sse.registerSseClient(instanceId, fakeRes, 'listener-tok')

      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/dismiss`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(200)
      expect(fakeRes.write).toHaveBeenCalledWith(`data: ${JSON.stringify({ _type: 'iftas_pending_count', count: 0 })}\n\n`)
    })

    it('dismiss preserves a retraction\'s mastodon_block_id instead of nulling it out', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'retraction', mastodonBlockId: 'blk_1' })
      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/dismiss`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(200)
      expect(env.db.getIftasDomainActionById(instanceId, action.id)).toMatchObject({ status: 'dismissed', mastodon_block_id: 'blk_1' })
    })

    it('reopen moves a dismissed action back to pending', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      env.db.resolveIftasDomainAction(instanceId, action.id, { status: 'dismissed', resolvedBy: null })

      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/reopen`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(200)
      expect(env.db.getIftasDomainActionById(instanceId, action.id)?.status).toBe('pending')
    })

    it('reopen rejects an action that is not dismissed', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/reopen`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(409)
      expect(env.db.getIftasDomainActionById(instanceId, action.id)?.status).toBe('pending')
    })

    it('cannot resolve an action belonging to a different instance', async () => {
      const { cookie } = await env.seedSession()
      const other = await env.seedSession({ instanceUrl: 'https://other.social' })
      const action = env.db.createIftasDomainAction({ instanceId: other.instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'new' })
      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/dismiss`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(404)
    })

    it('remove-block deletes the live block for a retraction', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const action = env.db.createIftasDomainAction({
        instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'retraction',
        suggestedSeverity: 'suspend', mastodonBlockId: 'blk_1',
      })
      vi.mocked(env.mastodon.mastodonRequest).mockResolvedValue({})

      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/remove-block`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(200)
      expect(env.mastodon.mastodonRequest).toHaveBeenCalledWith('https://test.social', 'access-token-value', '/api/v1/admin/domain_blocks/blk_1', 'DELETE')
      expect(env.db.getIftasDomainActionById(instanceId, action.id)?.status).toBe('applied')
    })

    it('remove-block refuses without calling Mastodon when the session token lacks admin:write', async () => {
      const { cookie, instanceId } = await env.seedSession({ scope: 'admin:read' })
      const action = env.db.createIftasDomainAction({
        instanceId, listIds: ['dni'], domain: 'spam.example', kind: 'retraction',
        suggestedSeverity: 'suspend', mastodonBlockId: 'blk_1',
      })

      const res = await request(env.app).post(`/api/iftas/queue/${action.id}/remove-block`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.status).toBe(403)
      expect(env.mastodon.mastodonRequest).not.toHaveBeenCalled()
      expect(env.db.getIftasDomainActionById(instanceId, action.id)?.status).toBe('pending')
    })

    it('cannot approve a retraction or remove-block a new-entry suggestion', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const newAction = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'a.example', kind: 'new' })
      const retraction = env.db.createIftasDomainAction({ instanceId, listIds: ['dni'], domain: 'b.example', kind: 'retraction', mastodonBlockId: 'blk_2' })

      const res1 = await request(env.app).post(`/api/iftas/queue/${retraction.id}/approve`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res1.status).toBe(400)
      const res2 = await request(env.app).post(`/api/iftas/queue/${newAction.id}/remove-block`).set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res2.status).toBe(400)
    })
  })
})
