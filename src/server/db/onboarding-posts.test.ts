import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('onboarding posts', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string

  beforeEach(async () => {
    db = await getDb()
    instanceId = globalThis.crypto.randomUUID()
    db.default.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://a.test', 'cid', 'csec')
  })

  function makeOtherInstance(): string {
    const id = globalThis.crypto.randomUUID()
    db.default.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(id, 'https://b.test', 'cid', 'csec')
    return id
  }

  // Default send-time snapshot for tests that don't care about its contents,
  // only about claim/dedupe behavior.
  const noopSnapshot = { delayMinutes: 0, conditionMatch: 'all' as const, conditions: [], targetLocale: null, excludedLocales: [] }

  describe('createOnboardingPost / getOnboardingPosts', () => {
    it('creates a post with the given fields', () => {
      const post = db.createOnboardingPost(instanceId, {
        template: 'Welcome, @{{username}}!', visibility: 'unlisted', delayMinutes: 0, enabled: true,
      })
      expect(post.instance_id).toBe(instanceId)
      expect(post.template).toBe('Welcome, @{{username}}!')
      expect(post.visibility).toBe('unlisted')
      expect(post.delay_minutes).toBe(0)
      expect(post.enabled).toBe(true)
    })

    it('lists posts ordered by delay_minutes then id, scoped to the instance', () => {
      const other = makeOtherInstance()
      db.createOnboardingPost(instanceId, { template: 'Later', visibility: 'public', delayMinutes: 1440, enabled: true })
      db.createOnboardingPost(instanceId, { template: 'Immediate', visibility: 'public', delayMinutes: 0, enabled: true })
      db.createOnboardingPost(other, { template: 'Other instance', visibility: 'public', delayMinutes: 0, enabled: true })

      const posts = db.getOnboardingPosts(instanceId)
      expect(posts.map(p => p.template)).toEqual(['Immediate', 'Later'])
    })
  })

  describe('updateOnboardingPost', () => {
    it('updates only the provided fields', () => {
      const post = db.createOnboardingPost(instanceId, {
        template: 'Original', visibility: 'unlisted', delayMinutes: 0, enabled: true,
      })
      const updated = db.updateOnboardingPost(post.id, instanceId, { template: 'Updated', enabled: false })
      expect(updated?.template).toBe('Updated')
      expect(updated?.enabled).toBe(false)
      expect(updated?.visibility).toBe('unlisted')
    })

    it('returns null when the post belongs to a different instance', () => {
      const other = makeOtherInstance()
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(db.updateOnboardingPost(post.id, other, { template: 'hijacked' })).toBeNull()
    })
  })

  describe('deleteOnboardingPost', () => {
    it('deletes a post scoped to the instance and returns false for a foreign post', () => {
      const other = makeOtherInstance()
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(db.deleteOnboardingPost(post.id, other)).toBe(false)
      expect(db.deleteOnboardingPost(post.id, instanceId)).toBe(true)
      expect(db.getOnboardingPosts(instanceId)).toHaveLength(0)
    })
  })

  describe('post_type / quote_status_url', () => {
    it('defaults post_type to "status" with a null quote_status_url', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(post.post_type).toBe('status')
      expect(post.quote_status_url).toBeNull()
    })

    it('creates a quote-type post with its target URL', () => {
      const post = db.createOnboardingPost(instanceId, {
        template: 'Check this out:', visibility: 'public', delayMinutes: 0, enabled: true,
        postType: 'quote', quoteStatusUrl: 'https://a.test/@admin/123',
      })
      expect(post.post_type).toBe('quote')
      expect(post.quote_status_url).toBe('https://a.test/@admin/123')
    })

    it('updates post_type and quote_status_url together', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      const updated = db.updateOnboardingPost(post.id, instanceId, {
        postType: 'quote', quoteStatusUrl: 'https://a.test/@admin/456',
      })
      expect(updated?.post_type).toBe('quote')
      expect(updated?.quote_status_url).toBe('https://a.test/@admin/456')
    })
  })

  describe('media (image + alt text)', () => {
    it('has_media is false and media fields are null for a fresh post', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(post.has_media).toBe(false)
      expect(post.media_mime).toBeNull()
      expect(post.media_alt_text).toBeNull()
    })

    it('setOnboardingPostMedia attaches an image and getOnboardingPostMedia returns the bytes', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      const data = Buffer.from('fake-image-bytes')
      const ok = db.setOnboardingPostMedia(post.id, instanceId, { data, mime: 'image/png', altText: 'A cat' })
      expect(ok).toBe(true)

      const metadata = db.getOnboardingPost(post.id, instanceId)!
      expect(metadata.has_media).toBe(true)
      expect(metadata.media_mime).toBe('image/png')
      expect(metadata.media_alt_text).toBe('A cat')
      expect(metadata).not.toHaveProperty('media_data')

      const media = db.getOnboardingPostMedia(post.id, instanceId)
      expect(media?.mime).toBe('image/png')
      expect(Buffer.from(media!.data).toString()).toBe('fake-image-bytes')
    })

    it('setOnboardingPostMedia returns false for a foreign post', () => {
      const other = makeOtherInstance()
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(db.setOnboardingPostMedia(post.id, other, { data: Buffer.from('x'), mime: 'image/png', altText: null })).toBe(false)
    })

    it('updateOnboardingPostMediaAltText updates the description without touching the image, and fails with no image', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(db.updateOnboardingPostMediaAltText(post.id, instanceId, 'no image yet')).toBe(false)

      db.setOnboardingPostMedia(post.id, instanceId, { data: Buffer.from('bytes'), mime: 'image/jpeg', altText: 'first' })
      expect(db.updateOnboardingPostMediaAltText(post.id, instanceId, 'updated')).toBe(true)
      expect(db.getOnboardingPost(post.id, instanceId)!.media_alt_text).toBe('updated')
      expect(db.getOnboardingPostMedia(post.id, instanceId)!.mime).toBe('image/jpeg')
    })

    it('clearOnboardingPostMedia removes the image and its metadata', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      db.setOnboardingPostMedia(post.id, instanceId, { data: Buffer.from('bytes'), mime: 'image/jpeg', altText: 'x' })
      expect(db.clearOnboardingPostMedia(post.id, instanceId)).toBe(true)

      const metadata = db.getOnboardingPost(post.id, instanceId)!
      expect(metadata.has_media).toBe(false)
      expect(metadata.media_mime).toBeNull()
      expect(metadata.media_alt_text).toBeNull()
      expect(db.getOnboardingPostMedia(post.id, instanceId)).toBeNull()
    })

    it('getOnboardingPostMedia returns null for a post with no image, or a foreign instance', () => {
      const other = makeOtherInstance()
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(db.getOnboardingPostMedia(post.id, instanceId)).toBeNull()
      db.setOnboardingPostMedia(post.id, instanceId, { data: Buffer.from('bytes'), mime: 'image/jpeg', altText: null })
      expect(db.getOnboardingPostMedia(post.id, other)).toBeNull()
    })
  })

  describe('is_draft', () => {
    it('defaults to false', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(post.is_draft).toBe(false)
    })

    it('can be created and updated', () => {
      const post = db.createOnboardingPost(instanceId, {
        template: '', visibility: 'public', delayMinutes: 0, enabled: false, isDraft: true,
      })
      expect(post.is_draft).toBe(true)

      const published = db.updateOnboardingPost(post.id, instanceId, { isDraft: false, template: 'Ready now' })
      expect(published?.is_draft).toBe(false)
      expect(published?.template).toBe('Ready now')
    })

    it('is excluded from getEnabledOnboardingPosts and getInstancesWithEnabledOnboardingPosts even when enabled', async () => {
      await db.setOnboardingEnabled(instanceId, true)
      db.createOnboardingPost(instanceId, {
        template: '', visibility: 'public', delayMinutes: 0, enabled: true, isDraft: true,
      })
      db.createOnboardingPost(instanceId, { template: 'Live post', visibility: 'public', delayMinutes: 0, enabled: true })

      const enabledPosts = db.getEnabledOnboardingPosts(instanceId)
      expect(enabledPosts.map(p => p.template)).toEqual(['Live post'])
      expect(db.getInstancesWithEnabledOnboardingPosts()).toEqual([{ instanceId, maxDelayMinutes: 0 }])
    })

    it('still appears in getOnboardingPosts (drafts are visible in the settings UI)', () => {
      db.createOnboardingPost(instanceId, {
        template: '', visibility: 'public', delayMinutes: 0, enabled: false, isDraft: true,
      })
      expect(db.getOnboardingPosts(instanceId)).toHaveLength(1)
    })
  })

  describe('conditions / condition_match', () => {
    it('defaults to an empty array and "all"', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(post.conditions).toEqual([])
      expect(post.condition_match).toBe('all')
    })

    it('round-trips a list of conditions and condition_match through create', () => {
      const post = db.createOnboardingPost(instanceId, {
        template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true,
        conditionMatch: 'any',
        conditions: [
          { field: 'followers_count', operator: '>', value: 5 },
          { field: 'has_avatar', operator: '=', value: 1 },
        ],
      })
      expect(post.condition_match).toBe('any')
      expect(post.conditions).toEqual([
        { field: 'followers_count', operator: '>', value: 5 },
        { field: 'has_avatar', operator: '=', value: 1 },
      ])
    })

    it('round-trips through update, and re-fetching from the db (not just the returned object)', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      db.updateOnboardingPost(post.id, instanceId, {
        conditionMatch: 'any',
        conditions: [{ field: 'statuses_count', operator: '<=', value: 3 }],
      })
      const refetched = db.getOnboardingPost(post.id, instanceId)!
      expect(refetched.condition_match).toBe('any')
      expect(refetched.conditions).toEqual([{ field: 'statuses_count', operator: '<=', value: 3 }])
    })

    it('an empty conditions array clears any previously set conditions', () => {
      const post = db.createOnboardingPost(instanceId, {
        template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true,
        conditions: [{ field: 'following_count', operator: '>', value: 1 }],
      })
      const updated = db.updateOnboardingPost(post.id, instanceId, { conditions: [] })
      expect(updated?.conditions).toEqual([])
    })
  })

  describe('target_locale', () => {
    it('defaults to null', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(post.target_locale).toBeNull()
    })

    it('round-trips through create and update', () => {
      const post = db.createOnboardingPost(instanceId, {
        template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true, targetLocale: 'de',
      })
      expect(post.target_locale).toBe('de')

      const updated = db.updateOnboardingPost(post.id, instanceId, { targetLocale: 'fr' })
      expect(updated?.target_locale).toBe('fr')

      const cleared = db.updateOnboardingPost(post.id, instanceId, { targetLocale: null })
      expect(cleared?.target_locale).toBeNull()
    })
  })

  describe('excluded_locales', () => {
    it('defaults to an empty array', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(post.excluded_locales).toEqual([])
    })

    it('round-trips through create and update, and re-fetching from the db', () => {
      const post = db.createOnboardingPost(instanceId, {
        template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true, excludedLocales: ['fr', 'de'],
      })
      expect(post.excluded_locales).toEqual(['fr', 'de'])

      db.updateOnboardingPost(post.id, instanceId, { excludedLocales: ['ja'] })
      const refetched = db.getOnboardingPost(post.id, instanceId)!
      expect(refetched.excluded_locales).toEqual(['ja'])
    })

    it('an empty array clears any previously set exclusions', () => {
      const post = db.createOnboardingPost(instanceId, {
        template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true, excludedLocales: ['fr'],
      })
      const updated = db.updateOnboardingPost(post.id, instanceId, { excludedLocales: [] })
      expect(updated?.excluded_locales).toEqual([])
    })
  })

  // Regression: a corrupted conditions/excluded_locales column (bad
  // migration, manual DB edit, future write-path bug) should degrade to the
  // empty default for that field rather than throwing out of getOnboardingPost
  // and 500ing the whole GET /posts endpoint.
  describe('shape-validated JSON columns', () => {
    function writeRaw(column: 'conditions' | 'excluded_locales', rawJson: string, postId: number) {
      db.default.prepare(`UPDATE onboarding_posts SET ${column} = ? WHERE id = ?`).run(rawJson, postId)
    }

    const corruptValues = [
      ['JSON string', '"false"'],
      ['JSON number', '42'],
      ['JSON boolean true', 'true'],
      ['JSON object', '{"a":1}'],
      ['malformed JSON', '{not json'],
    ] as const

    for (const [desc, raw] of corruptValues) {
      it(`conditions falls back to [] when the DB holds ${desc}`, () => {
        const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
        writeRaw('conditions', raw, post.id)
        expect(db.getOnboardingPost(post.id, instanceId)!.conditions).toEqual([])
      })

      it(`excluded_locales falls back to [] when the DB holds ${desc}`, () => {
        const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
        writeRaw('excluded_locales', raw, post.id)
        expect(db.getOnboardingPost(post.id, instanceId)!.excluded_locales).toEqual([])
      })
    }

    it('conditions falls back to [] when the array holds shapes missing field/operator/value', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      writeRaw('conditions', '[{"field":"followers_count"}]', post.id)
      expect(db.getOnboardingPost(post.id, instanceId)!.conditions).toEqual([])
    })

    it('excluded_locales falls back to [] when the array holds non-strings', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      writeRaw('excluded_locales', '[1, 2, 3]', post.id)
      expect(db.getOnboardingPost(post.id, instanceId)!.excluded_locales).toEqual([])
    })
  })

  describe('getInstancesWithEnabledOnboardingPosts', () => {
    it('returns only instances with the master toggle on and at least one enabled post, with the max delay', async () => {
      const other = makeOtherInstance()
      db.createOnboardingPost(instanceId, { template: 'A', visibility: 'public', delayMinutes: 0, enabled: true })
      db.createOnboardingPost(instanceId, { template: 'B', visibility: 'public', delayMinutes: 4320, enabled: true })
      db.createOnboardingPost(instanceId, { template: 'C', visibility: 'public', delayMinutes: 999999, enabled: false })
      db.createOnboardingPost(other, { template: 'D', visibility: 'public', delayMinutes: 0, enabled: true })
      await db.setOnboardingEnabled(instanceId, true)
      // `other` has an enabled post too, but its master toggle stays off.

      const result = db.getInstancesWithEnabledOnboardingPosts()
      expect(result).toEqual([{ instanceId, maxDelayMinutes: 4320 }])
    })

    it('excludes an instance with the master toggle off even if it has enabled posts', () => {
      db.createOnboardingPost(instanceId, { template: 'A', visibility: 'public', delayMinutes: 0, enabled: true })
      expect(db.getInstancesWithEnabledOnboardingPosts()).toEqual([])
    })
  })

  describe('claimOnboardingSend', () => {
    it('returns a row id on first claim and null on a second claim for the same (post, account)', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      const first = db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)
      expect(first).not.toBeNull()
      const second = db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)
      expect(second).toBeNull()
    })

    it('allows the same account to be claimed independently for different posts', () => {
      const postA = db.createOnboardingPost(instanceId, { template: 'A', visibility: 'public', delayMinutes: 0, enabled: true })
      const postB = db.createOnboardingPost(instanceId, { template: 'B', visibility: 'public', delayMinutes: 60, enabled: true })
      expect(db.claimOnboardingSend(postA.id, instanceId, 'acct-1', 'alice', noopSnapshot)).not.toBeNull()
      expect(db.claimOnboardingSend(postB.id, instanceId, 'acct-1', 'alice', noopSnapshot)).not.toBeNull()
    })

    it('stores the delay/conditions/language snapshot as it was at claim time', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      const rowId = db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', {
        delayMinutes: 4320, conditionMatch: 'any',
        conditions: [{ field: 'followers_count', operator: '>', value: 5 }],
        targetLocale: 'en', excludedLocales: [],
      })!
      const row = db.default.prepare(
        'SELECT delay_minutes, condition_match, conditions, target_locale FROM onboarding_post_sends WHERE id = ?'
      ).get(rowId) as { delay_minutes: number; condition_match: string; conditions: string; target_locale: string }
      expect(row.delay_minutes).toBe(4320)
      expect(row.condition_match).toBe('any')
      expect(JSON.parse(row.conditions)).toEqual([{ field: 'followers_count', operator: '>', value: 5 }])
      expect(row.target_locale).toBe('en')
    })
  })

  describe('setOnboardingSendStatusId / deleteOnboardingSend', () => {
    it('sets status_id, posted_at, and status_url, and delete removes the row', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      const rowId = db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)!
      db.setOnboardingSendStatusId(rowId, 'status-123', 1_700_000_000, 'https://mastodon.example/@bot/status-123')

      const row = db.default.prepare('SELECT status_id, posted_at, status_url FROM onboarding_post_sends WHERE id = ?').get(rowId) as {
        status_id: string; posted_at: number; status_url: string
      }
      expect(row.status_id).toBe('status-123')
      expect(row.posted_at).toBe(1_700_000_000)
      expect(row.status_url).toBe('https://mastodon.example/@bot/status-123')

      db.deleteOnboardingSend(rowId)
      expect(db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)).not.toBeNull()
    })

    it('allows a null status_url', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      const rowId = db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)!
      db.setOnboardingSendStatusId(rowId, 'status-123', 1_700_000_000, null)

      const row = db.default.prepare('SELECT status_url FROM onboarding_post_sends WHERE id = ?').get(rowId) as { status_url: string | null }
      expect(row.status_url).toBeNull()
    })
  })

  describe('sweeps', () => {
    it('deleteStaleClaimedOnboardingSends removes only unposted rows older than the cutoff', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      const staleRow = db.claimOnboardingSend(post.id, instanceId, 'stale-acct', 'stale', noopSnapshot)!
      const postedRow = db.claimOnboardingSend(post.id, instanceId, 'posted-acct', 'posted', noopSnapshot)!
      db.setOnboardingSendStatusId(postedRow, 'status-1', Math.floor(Date.now() / 1000), null)
      db.default.prepare('UPDATE onboarding_post_sends SET created_at = ? WHERE id = ?').run(0, staleRow)

      db.deleteStaleClaimedOnboardingSends(Math.floor(Date.now() / 1000))

      expect(db.default.prepare('SELECT 1 FROM onboarding_post_sends WHERE id = ?').get(staleRow)).toBeUndefined()
      expect(db.default.prepare('SELECT 1 FROM onboarding_post_sends WHERE id = ?').get(postedRow)).toBeDefined()
    })

    it('deleteOldOnboardingSends removes rows older than the cutoff regardless of status', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      const oldRow = db.claimOnboardingSend(post.id, instanceId, 'old-acct', 'old', noopSnapshot)!
      db.default.prepare('UPDATE onboarding_post_sends SET created_at = ? WHERE id = ?').run(0, oldRow)
      const recentRow = db.claimOnboardingSend(post.id, instanceId, 'recent-acct', 'recent', noopSnapshot)!

      db.deleteOldOnboardingSends(Math.floor(Date.now() / 1000) - 60)

      expect(db.default.prepare('SELECT 1 FROM onboarding_post_sends WHERE id = ?').get(oldRow)).toBeUndefined()
      expect(db.default.prepare('SELECT 1 FROM onboarding_post_sends WHERE id = ?').get(recentRow)).toBeDefined()
    })
  })

  describe('countOnboardingSendsSince', () => {
    it('counts only confirmed sends (status_id set) within the window', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      // Confirmed and recent → counted.
      const confirmed = db.claimOnboardingSend(post.id, instanceId, 'a1', 'a1', noopSnapshot)!
      db.setOnboardingSendStatusId(confirmed, 'status-1', 1_700_000_000, null)
      // Claimed but not confirmed (status_id null) → not counted.
      db.claimOnboardingSend(post.id, instanceId, 'a2', 'a2', noopSnapshot)
      // Confirmed but old → not counted.
      const old = db.claimOnboardingSend(post.id, instanceId, 'a3', 'a3', noopSnapshot)!
      db.setOnboardingSendStatusId(old, 'status-3', 1_700_000_000, null)
      db.default.prepare('UPDATE onboarding_post_sends SET created_at = ? WHERE id = ?').run(0, old)

      expect(db.countOnboardingSendsSince(instanceId, Math.floor(Date.now() / 1000) - 3600)).toBe(1)
    })
  })

  describe('getOnboardingSendHistory', () => {
    it('filters usernameFilter case-insensitively', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      const send = db.claimOnboardingSend(post.id, instanceId, 'a1', 'Alice', noopSnapshot)!
      db.setOnboardingSendStatusId(send, 'status-1', 1_700_000_000, null)
      const otherSend = db.claimOnboardingSend(post.id, instanceId, 'a2', 'Bob', noopSnapshot)!
      db.setOnboardingSendStatusId(otherSend, 'status-2', 1_700_000_000, null)

      const { entries, total } = db.getOnboardingSendHistory(instanceId, 10, 0, 'ALICE')
      expect(total).toBe(1)
      expect(entries).toHaveLength(1)
      expect(entries[0].account_username).toBe('Alice')
    })

    // Regression guard: SQLite's LOWER() only folds ASCII, while
    // .toLowerCase() is Unicode-aware. Pre-lowering usernameFilter in JS
    // and comparing against SQL LOWER(column) would fail to match an
    // exact-case search containing a non-ASCII uppercase letter.
    it('matches an exact-case filter containing non-ASCII characters', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      const send = db.claimOnboardingSend(post.id, instanceId, 'a1', 'Émile', noopSnapshot)!
      db.setOnboardingSendStatusId(send, 'status-1', 1_700_000_000, null)

      const { entries, total } = db.getOnboardingSendHistory(instanceId, 10, 0, 'Émile')
      expect(total).toBe(1)
      expect(entries).toHaveLength(1)
      expect(entries[0].account_username).toBe('Émile')
    })
  })

  describe('deleteOnboardingSendsForAccount', () => {
    it('removes an account\'s send records and returns the count', () => {
      const post = db.createOnboardingPost(instanceId, { template: 'X', visibility: 'public', delayMinutes: 0, enabled: true })
      db.claimOnboardingSend(post.id, instanceId, 'a1', 'a1', noopSnapshot)
      db.claimOnboardingSend(post.id, instanceId, 'a2', 'a2', noopSnapshot)

      expect(db.deleteOnboardingSendsForAccount(instanceId, 'a1')).toBe(1)
      expect(db.deleteOnboardingSendsForAccount(instanceId, 'a1')).toBe(0)
      expect(db.default.prepare('SELECT COUNT(*) c FROM onboarding_post_sends WHERE instance_id = ?').get(instanceId)).toEqual({ c: 1 })
    })
  })
})
