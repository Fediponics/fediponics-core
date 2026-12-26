import { beforeEach, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import {
  DEFAULT_MISC_SIGNALS, DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS,
  DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS, DEFAULT_IPQS_EMAIL_SIGNALS, DEFAULT_IPQS_IP_SIGNALS,
} from '../../shared/scanner-signal-configs.js'
import { LEGACY_SIGNAL_BASELINE } from '../../shared/legacy-signal-baseline.js'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY ??= randomBytes(32).toString('base64')

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('scanner config', () => {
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

  describe('approve pending', () => {
    it('defaults to off at 10', () => {
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.approve_enabled).toBe(false)
      expect(config.approve_threshold).toBe(10)
    })

    it('is not turned on by the approval-mode activation default', () => {
      db.enableRejectIfUnsaved(instanceId)
      expect(db.getOrCreateScannerConfig(instanceId).approve_enabled).toBe(false)
    })
  })

  describe('reject pending', () => {
    it('defaults to off at 90', () => {
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.reject_enabled).toBe(false)
      expect(config.reject_threshold).toBe(90)
    })

    it('round-trips a saved threshold and flag', () => {
      db.updateScannerConfig(instanceId, { reject_enabled: true, reject_threshold: 80 })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.reject_enabled).toBe(true)
      expect(config.reject_threshold).toBe(80)
    })

    it('turns on for an unsaved setting and needs admin:write', () => {
      db.updateScannerConfig(instanceId, { silence_enabled: false, freeze_enabled: false })
      expect(db.enableRejectIfUnsaved(instanceId)).toBe(true)
      expect(db.getOrCreateScannerConfig(instanceId).reject_enabled).toBe(true)
      expect(db.getScannerUserIntent(instanceId).scanner_needs_admin_write).toBe(true)
    })

    it('leaves a saved setting alone', () => {
      db.updateScannerConfig(instanceId, { reject_enabled: true })
      db.updateScannerConfig(instanceId, { reject_enabled: false })
      expect(db.enableRejectIfUnsaved(instanceId)).toBe(false)
      expect(db.getOrCreateScannerConfig(instanceId).reject_enabled).toBe(false)
    })
  })

  describe('defaults', () => {
    it('creates default config on first access', () => {
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.enabled).toBe(false)
      expect(config.interval_minutes).toBe(5)
      expect(config.silence_threshold).toBe(70)
      expect(config.freeze_threshold).toBe(90)
      expect(config.suspend_threshold).toBe(95)
    })

    it('defaults all scoring tests to enabled', () => {
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.misc_signals.suspiciousTlds.enabled).toBe(true)
      expect(config.misc_signals.commonTlds.enabled).toBe(true)
      expect(config.misc_signals.subdomain.enabled).toBe(true)
      expect(config.misc_signals.nightSignup.enabled).toBe(true)
    })

    it('defaults scoring test scores to their hardcoded values', () => {
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.misc_signals.suspiciousTlds.score).toBe(30)
      expect(config.misc_signals.commonTlds.score).toBe(30)
      expect(config.misc_signals.subdomain.score).toBe(25)
      expect(config.misc_signals.nightSignup.score).toBe(35)
    })

    it('defaults custom TLD lists to null (use built-in)', () => {
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.suspicious_tlds_custom).toBeNull()
      expect(config.common_tlds_custom).toBeNull()
      expect(config.not_common_provider_custom).toBeNull()
    })

    it('defaults ephemeral_token_mode to false (token persists across logouts)', () => {
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.ephemeral_token_mode).toBe(false)
    })

    it('round-trips ephemeral_token_mode through updateScannerConfig', () => {
      db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
      expect(db.getOrCreateScannerConfig(instanceId).ephemeral_token_mode).toBe(true)
      db.updateScannerConfig(instanceId, { ephemeral_token_mode: false })
      expect(db.getOrCreateScannerConfig(instanceId).ephemeral_token_mode).toBe(false)
    })
  })

  describe('new signals stay off for existing instances', () => {
    const SIGNAL_DEFAULTS = {
      username_signals: DEFAULT_USERNAME_SIGNALS, email_signals: DEFAULT_EMAIL_SIGNALS, account_signals: DEFAULT_ACCOUNT_SIGNALS,
      activity_signals: DEFAULT_ACTIVITY_SIGNALS, post_signals: DEFAULT_POST_SIGNALS, ip_signals: DEFAULT_IP_SIGNALS,
      ipqs_email_signals: DEFAULT_IPQS_EMAIL_SIGNALS, ipqs_ip_signals: DEFAULT_IPQS_IP_SIGNALS, misc_signals: DEFAULT_MISC_SIGNALS,
    }
    const enabledChecks = (config: object) => Object.values(config).filter((c: { enabled: boolean }) => c.enabled)

    const insertRow = (columns: Record<string, string>) => {
      const keys = Object.keys(columns)
      db.default.prepare(`INSERT INTO bot_scanner_config (instance_id${keys.map((k) => `, ${k}`).join('')}) VALUES (?${', ?'.repeat(keys.length)})`)
        .run(instanceId, ...Object.values(columns))
    }

    it('a newly created instance gets exactly the defaults, as its baseline', async () => {
      ;(await import('../encryption.js')).initEncryption()
      const { id } = db.insertInstance('https://new.example', 'cid', 'csec', 'read')
      const row = db.default.prepare('SELECT signal_baseline FROM bot_scanner_config WHERE instance_id = ?').get(id) as { signal_baseline: string }
      expect(JSON.parse(row.signal_baseline)).toEqual(SIGNAL_DEFAULTS)
      const config = db.getOrCreateScannerConfig(id)
      for (const [column, defaults] of Object.entries(SIGNAL_DEFAULTS)) {
        expect(config[column as keyof typeof SIGNAL_DEFAULTS], column).toEqual(defaults)
      }
    })

    it('a row migrated by 023 reads as it did before, for partial, empty and corrupt groups', async () => {
      insertRow({
        signal_baseline: JSON.stringify(LEGACY_SIGNAL_BASELINE),
        username_signals: JSON.stringify({ hex: { enabled: false, score: 30 } }),
        email_signals: JSON.stringify({ stopForumSpam: { enabled: true, score: 90 } }),
        misc_signals: '{not json',
      })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.username_signals).toEqual({
        ...DEFAULT_USERNAME_SIGNALS, hex: { enabled: false, score: 30 },
        similarUsername: { ...DEFAULT_USERNAME_SIGNALS.similarUsername, enabled: false },
        usernameTemplate: { ...DEFAULT_USERNAME_SIGNALS.usernameTemplate, enabled: false },
        numberedUsername: { ...DEFAULT_USERNAME_SIGNALS.numberedUsername, enabled: false },
      })
      expect(config.email_signals.stopForumSpam).toEqual({ enabled: true, score: 90, useBlacklist: false, hashEmail: true })
      // A corrupt group falls back to the baseline, not to all-off.
      expect(config.misc_signals).toEqual(DEFAULT_MISC_SIGNALS)
      expect(config.account_signals).toEqual(DEFAULT_ACCOUNT_SIGNALS)
    })

    it('a signal missing from both the baseline and the stored group reads as off', () => {
      const { hex: _hex, ...olderBaseline } = DEFAULT_USERNAME_SIGNALS
      insertRow({ signal_baseline: JSON.stringify({ username_signals: olderBaseline }) })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.username_signals.hex).toEqual({ ...DEFAULT_USERNAME_SIGNALS.hex, enabled: false })
      expect(config.username_signals.trailingDigits).toEqual(DEFAULT_USERNAME_SIGNALS.trailingDigits)
    })

    it('an empty baseline and no settings stored reads every signal as off', () => {
      insertRow({ signal_baseline: '{}' })
      const config = db.getOrCreateScannerConfig(instanceId)
      for (const [column, defaults] of Object.entries(SIGNAL_DEFAULTS)) {
        expect(enabledChecks(config[column as keyof typeof SIGNAL_DEFAULTS]), column).toEqual([])
        expect(Object.keys(config[column as keyof typeof SIGNAL_DEFAULTS]), column).toEqual(Object.keys(defaults))
      }
      // Other default fields survive, only `enabled` is forced off.
      expect(config.email_signals.stopForumSpam).toEqual({ ...DEFAULT_EMAIL_SIGNALS.stopForumSpam, enabled: false })
      expect(config.misc_signals.multipleIps).toEqual({ ...DEFAULT_MISC_SIGNALS.multipleIps, enabled: false })
    })

    it('first activation moves an untouched baseline to today\'s defaults, but keeps one with saved signals', () => {
      const { hex: _hex, ...older } = DEFAULT_USERNAME_SIGNALS
      insertRow({ signal_baseline: JSON.stringify({ username_signals: older }) })
      const other = globalThis.crypto.randomUUID()
      db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
        .run(other, 'https://other.social', 'cid', 'csecret')
      db.default.prepare('INSERT INTO bot_scanner_config (instance_id, signal_baseline, misc_signals) VALUES (?, ?, ?)')
        .run(other, JSON.stringify({ username_signals: older }), JSON.stringify({ noAvatar: { enabled: true, score: 10 } }))

      expect(db.markInstanceActivated(instanceId)).toBe(true)
      expect(db.markInstanceActivated(other)).toBe(true)

      expect(db.getOrCreateScannerConfig(instanceId).username_signals.hex).toEqual(DEFAULT_USERNAME_SIGNALS.hex)
      expect(db.getOrCreateScannerConfig(other).username_signals.hex.enabled).toBe(false)
    })

    it('a malformed check in the baseline is dropped, not passed to scoring', () => {
      insertRow({ signal_baseline: JSON.stringify({
        misc_signals: { ...DEFAULT_MISC_SIGNALS, decorativeScript: true, domainAge: { enabled: true } },
        username_signals: { ...DEFAULT_USERNAME_SIGNALS, hex: 5 },
      }) })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.misc_signals.decorativeScript).toEqual({ ...DEFAULT_MISC_SIGNALS.decorativeScript, enabled: false })
      expect(config.misc_signals.domainAge).toEqual({ ...DEFAULT_MISC_SIGNALS.domainAge, enabled: true })
      expect(config.username_signals.hex).toEqual({ ...DEFAULT_USERNAME_SIGNALS.hex, enabled: false })
    })

    it('a missing or corrupt baseline reads as the legacy defaults, not all off', () => {
      insertRow({ signal_baseline: '{not json' })
      const { config, baseline } = db.getScannerConfigWithBaseline(instanceId)
      expect(config.account_signals).toEqual(LEGACY_SIGNAL_BASELINE.account_signals)
      expect(baseline.username_signals).toEqual({
        ...LEGACY_SIGNAL_BASELINE.username_signals,
        similarUsername: { ...DEFAULT_USERNAME_SIGNALS.similarUsername, enabled: false },
        usernameTemplate: { ...DEFAULT_USERNAME_SIGNALS.usernameTemplate, enabled: false },
        numberedUsername: { ...DEFAULT_USERNAME_SIGNALS.numberedUsername, enabled: false },
      })
    })
  })

  describe('updates', () => {
    it('updates individual fields', () => {
      db.getOrCreateScannerConfig(instanceId)
      db.updateScannerConfig(instanceId, { enabled: true, interval_minutes: 15 })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.enabled).toBe(true)
      expect(config.interval_minutes).toBe(15)
    })

    it('returns enabled instance ids', () => {
      db.getOrCreateScannerConfig(instanceId)
      db.updateScannerConfig(instanceId, { enabled: true })
      expect(db.getAllEnabledScannerInstanceIds()).toContain(instanceId)
    })

    it('does not return disabled instances', () => {
      db.getOrCreateScannerConfig(instanceId)
      expect(db.getAllEnabledScannerInstanceIds()).not.toContain(instanceId)
    })

    it('updates scoring test enabled flags', () => {
      db.getOrCreateScannerConfig(instanceId)
      db.updateScannerConfig(instanceId, {
        misc_signals: { ...DEFAULT_MISC_SIGNALS, suspiciousTlds: { enabled: false, score: 30 }, nightSignup: { enabled: false, score: 35 } },
      })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.misc_signals.suspiciousTlds.enabled).toBe(false)
      expect(config.misc_signals.nightSignup.enabled).toBe(false)
    })

    it('updates scoring test scores', () => {
      db.getOrCreateScannerConfig(instanceId)
      db.updateScannerConfig(instanceId, {
        misc_signals: { ...DEFAULT_MISC_SIGNALS, suspiciousTlds: { enabled: true, score: 50 }, subdomain: { enabled: true, score: 10 } },
      })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.misc_signals.suspiciousTlds.score).toBe(50)
      expect(config.misc_signals.subdomain.score).toBe(10)
    })
  })

  describe('custom TLD lists', () => {
    it('round-trips suspicious_tlds_custom as a string array', () => {
      db.getOrCreateScannerConfig(instanceId)
      db.updateScannerConfig(instanceId, { suspicious_tlds_custom: ['tk', 'xyz', 'top'] })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.suspicious_tlds_custom).toEqual(['tk', 'xyz', 'top'])
    })

    it('round-trips common_tlds_custom as a string array', () => {
      db.getOrCreateScannerConfig(instanceId)
      db.updateScannerConfig(instanceId, { common_tlds_custom: ['com', 'net', 'social'] })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.common_tlds_custom).toEqual(['com', 'net', 'social'])
    })

    it('can reset custom TLD list back to null', () => {
      db.getOrCreateScannerConfig(instanceId)
      db.updateScannerConfig(instanceId, { suspicious_tlds_custom: ['tk'] })
      db.updateScannerConfig(instanceId, { suspicious_tlds_custom: null })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.suspicious_tlds_custom).toBeNull()
    })

    it('round-trips not_common_provider_custom as a string array', () => {
      db.getOrCreateScannerConfig(instanceId)
      db.updateScannerConfig(instanceId, { not_common_provider_custom: ['gmail.com', 'fastmail.com'] })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.not_common_provider_custom).toEqual(['gmail.com', 'fastmail.com'])
    })

    it('can reset not_common_provider_custom back to null', () => {
      db.getOrCreateScannerConfig(instanceId)
      db.updateScannerConfig(instanceId, { not_common_provider_custom: ['gmail.com'] })
      db.updateScannerConfig(instanceId, { not_common_provider_custom: null })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.not_common_provider_custom).toBeNull()
    })
  })

  // Regression: a non-array JSON value in a *_custom column (e.g. the string
  // "false", a number, or an object) used to flow through safeJsonParse as
  // `string[]` and crash UI code at .join(). The parser now validates shape.
  describe('shape-validated JSON columns', () => {
    async function writeRaw(column: string, rawJson: string) {
      const rawDb = (await import('./index.js')).default
      db.getOrCreateScannerConfig(instanceId)
      rawDb.prepare(`UPDATE bot_scanner_config SET ${column} = ? WHERE instance_id = ?`).run(rawJson, instanceId)
    }

    const corruptValues = [
      ['JSON string', '"false"'],
      ['JSON number', '42'],
      ['JSON boolean true', 'true'],
      ['JSON null literal', 'null'],
      ['JSON object', '{"a":1}'],
      ['malformed JSON', '{not json'],
    ] as const

    const stringArrayColumns = [
      'suspicious_tlds_custom',
      'common_tlds_custom',
      'payment_domains_custom',
      'commercial_domains_custom',
      'not_common_provider_custom',
      'last_run_service_errors',
      'last_run_warnings',
    ] as const

    for (const column of stringArrayColumns) {
      for (const [desc, raw] of corruptValues) {
        it(`returns null for ${column} when DB holds ${desc}`, async () => {
          await writeRaw(column, raw)
          const config = db.getOrCreateScannerConfig(instanceId)
          expect(config[column]).toBeNull()
        })
      }

      it(`returns null for ${column} when array contains non-strings`, async () => {
        await writeRaw(column, '[1, 2, 3]')
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config[column]).toBeNull()
      })

      it(`accepts valid string array for ${column} (and .join works)`, async () => {
        await writeRaw(column, '["a","b","c"]')
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config[column]).toEqual(['a', 'b', 'c'])
        expect(() => (config[column] ?? []).join(' ')).not.toThrow()
      })
    }

    const objectArrayColumns = ['commercial_keyword_lists', 'custom_keyword_groups'] as const

    for (const column of objectArrayColumns) {
      for (const [desc, raw] of corruptValues) {
        it(`returns null for ${column} when DB holds ${desc}`, async () => {
          await writeRaw(column, raw)
          const config = db.getOrCreateScannerConfig(instanceId)
          expect(config[column]).toBeNull()
        })
      }

      it(`returns null for ${column} when array contains primitives`, async () => {
        await writeRaw(column, '[1, "x", true]')
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config[column]).toBeNull()
      })
    }

    const signalColumns = [
      'username_signals',
      'email_signals',
      'account_signals',
      'activity_signals',
      'post_signals',
      'ip_signals',
    ] as const

    for (const column of signalColumns) {
      it(`falls back to defaults for ${column} when DB holds an array`, async () => {
        await writeRaw(column, '[1,2,3]')
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config[column]).toBeDefined()
        expect(typeof config[column]).toBe('object')
        expect(Array.isArray(config[column])).toBe(false)
      })

      it(`falls back to defaults for ${column} when DB holds a primitive`, async () => {
        await writeRaw(column, '"oops"')
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(typeof config[column]).toBe('object')
        expect(Array.isArray(config[column])).toBe(false)
      })
    }

    // unconfirmedEmail.bands falls back to DEFAULT_UNCONFIRMED_EMAIL_BANDS,
    // not null like the plain custom-list columns — easy to assume the
    // more common null-fallback shape. isValidMiscSignalsConfig rejects
    // the whole blob when bands is malformed, so the fallback is full defaults.
    describe('misc_signals.unconfirmedEmail.bands', () => {
      const corruptBandsValues = [
        ['JSON string', 'false'],
        ['JSON number', 42],
        ['JSON boolean true', true],
        ['JSON null literal', null],
        ['JSON object', { a: 1 }],
      ] as const

      for (const [desc, bad] of corruptBandsValues) {
        it(`falls back to the default bands when bands holds ${desc}`, async () => {
          await writeRaw('misc_signals', JSON.stringify({ unconfirmedEmail: { bands: bad } }))
          const config = db.getOrCreateScannerConfig(instanceId)
          expect(config.misc_signals.unconfirmedEmail.bands).toEqual([{ hours: 48, score: 15 }])
        })
      }

      it('falls back to the default bands when the whole misc_signals column is malformed JSON', async () => {
        await writeRaw('misc_signals', '{not json')
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.misc_signals.unconfirmedEmail.bands).toEqual([{ hours: 48, score: 15 }])
      })

      it('falls back to the default bands when hours is out of range', async () => {
        await writeRaw('misc_signals', JSON.stringify({ unconfirmedEmail: { bands: [{ hours: 0, score: 10 }] } }))
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.misc_signals.unconfirmedEmail.bands).toEqual([{ hours: 48, score: 15 }])
      })

      it('falls back to the default bands when the array holds more than the max tier count', async () => {
        const tooMany = Array.from({ length: 11 }, (_, i) => ({ hours: i + 1, score: 10 }))
        await writeRaw('misc_signals', JSON.stringify({ unconfirmedEmail: { bands: tooMany } }))
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.misc_signals.unconfirmedEmail.bands).toEqual([{ hours: 48, score: 15 }])
      })

      it('accepts a valid multi-tier bands array', async () => {
        const bands = [{ hours: 6, score: 5 }, { hours: 168, score: 30 }]
        await writeRaw('misc_signals', JSON.stringify({ unconfirmedEmail: { enabled: false, bands } }))
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.misc_signals.unconfirmedEmail.bands).toEqual(bands)
      })
    })

    // Regression: a stored sub-object (fraudScore/country/unconfirmedEmail)
    // that's present but shape-incomplete (e.g. `enabled` toggled without
    // its array field) used to read back with that field undefined;
    // buildScoringOptions then calls .sort()/.find() on it unconditionally
    // and crashes. The read merge is now two levels deep specifically so
    // this can't happen, regardless of how the incomplete shape got into
    // the DB (partial API write, migration edge case, etc.).
    describe('partial nested sub-objects fill in missing array fields from defaults', () => {
      it('misc_signals.unconfirmedEmail.bands defaults when only enabled is stored', async () => {
        await writeRaw('misc_signals', JSON.stringify({ unconfirmedEmail: { enabled: true } }))
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.misc_signals.unconfirmedEmail.enabled).toBe(true)
        expect(config.misc_signals.unconfirmedEmail.bands).toEqual([{ hours: 48, score: 15 }])
      })

      it('ipqs_ip_signals.country.entries defaults to [] when only enabled is stored', async () => {
        await writeRaw('ipqs_ip_signals', JSON.stringify({ country: { enabled: true } }))
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.ipqs_ip_signals.country.enabled).toBe(true)
        expect(config.ipqs_ip_signals.country.entries).toEqual([])
      })

      it('ipqs_email_signals.fraudScore.bands defaults when only enabled is stored', async () => {
        await writeRaw('ipqs_email_signals', JSON.stringify({ fraudScore: { enabled: false } }))
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.ipqs_email_signals.fraudScore.enabled).toBe(false)
        expect(config.ipqs_email_signals.fraudScore.bands.length).toBeGreaterThan(0)
      })

      it('a sibling key (honeypot) untouched by a partial write keeps its own default', async () => {
        await writeRaw('ipqs_email_signals', JSON.stringify({ disposable: { enabled: true, score: 40 } }))
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.ipqs_email_signals.disposable).toEqual({ enabled: true, score: 40 })
        expect(config.ipqs_email_signals.honeypot).toEqual({ enabled: false, score: 50 })
      })
    })

    // Regression: sanitizeMiscSignals/etc used to be whole-blob validators, so
    // one shape-invalid sub-field (out-of-range score, corrupt legacy data, a
    // future write-path bug) caused ALL sibling customizations in the same
    // stored blob to revert to defaults on read, not just the invalid field.
    describe('a shape-invalid field does not wipe out valid sibling fields on read', () => {
      it('an out-of-range score on one field leaves a valid sibling field intact', async () => {
        await writeRaw('misc_signals', JSON.stringify({
          suspiciousTlds: { enabled: true, score: 999 }, // invalid: out of range
          nightSignup: { enabled: false, score: 60 },    // valid
        }))
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.misc_signals.nightSignup).toEqual({ enabled: false, score: 60 })
        expect(config.misc_signals.suspiciousTlds).toEqual({ enabled: true, score: 30 }) // reverted alone
      })

      it('an over-max-tier-count bands array on one field leaves a valid sibling field intact', async () => {
        const tooMany = Array.from({ length: 11 }, (_, i) => ({ hours: i + 1, score: 10 }))
        await writeRaw('misc_signals', JSON.stringify({
          unconfirmedEmail: { enabled: true, bands: tooMany }, // invalid: over MAX_UNCONFIRMED_EMAIL_BANDS
          nightSignup: { enabled: false, score: 60 },          // valid
        }))
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.misc_signals.nightSignup).toEqual({ enabled: false, score: 60 })
        expect(config.misc_signals.unconfirmedEmail.bands).toEqual([{ hours: 48, score: 15 }])
      })

      // Regression: `enabled` and `score` on the SAME check used to be
      // validated as one atomic unit, so an out-of-range score dragged a
      // valid, non-default `enabled` customization down with it. Uses
      // enabled:false specifically (non-default) so the assertion can't
      // coincidentally pass just because the default happens to match.
      it('an out-of-range score does not discard a valid enabled customization on the same check', async () => {
        await writeRaw('misc_signals', JSON.stringify({
          nightSignup: { enabled: false, score: 999 }, // enabled is a real customization; score is corrupt
        }))
        const config = db.getOrCreateScannerConfig(instanceId)
        expect(config.misc_signals.nightSignup).toEqual({ enabled: false, score: 35 }) // enabled kept, score reverted alone
      })
    })
  })

  describe('sweepCorruptScannerJson', () => {
    async function readRaw(column: string): Promise<unknown> {
      const rawDb = (await import('./index.js')).default
      const row = rawDb.prepare(`SELECT ${column} AS value FROM bot_scanner_config WHERE instance_id = ?`).get(instanceId) as { value: unknown }
      return row.value
    }

    async function writeRawDirect(column: string, rawJson: string) {
      const rawDb = (await import('./index.js')).default
      db.getOrCreateScannerConfig(instanceId)
      rawDb.prepare(`UPDATE bot_scanner_config SET ${column} = ? WHERE instance_id = ?`).run(rawJson, instanceId)
    }

    it.each([
      ['number stored as JSON', 'commercial_domains_custom', '20'],
      ['quoted string', 'payment_domains_custom', '"oops"'],
      ['boolean', 'suspicious_tlds_custom', 'true'],
      ['object instead of array', 'common_tlds_custom', '{"a":1}'],
      ['malformed JSON', 'last_run_service_errors', '{not json'],
      ['array of numbers', 'commercial_domains_custom', '[1,2,3]'],
      ['quoted string', 'not_common_provider_custom', '"gmail.com"'],
    ])('nulls out string[] column with %s', async (_desc, column, raw) => {
      await writeRawDirect(column, raw)
      const { sweepCorruptScannerJson } = await import('./schema.js')
      sweepCorruptScannerJson()
      expect(await readRaw(column)).toBeNull()
    })

    it.each([
      ['number stored as JSON', 'commercial_keyword_lists', '20'],
      ['quoted string', 'commercial_keyword_lists', '"oops"'],
      ['malformed JSON', 'custom_keyword_groups', '{not json'],
      ['array of strings (not objects)', 'commercial_keyword_lists', '["t.me"]'],
      ['array of mixed primitives', 'custom_keyword_groups', '[1,"x",true]'],
    ])('nulls out object[] column with %s', async (_desc, column, raw) => {
      await writeRawDirect(column, raw)
      const { sweepCorruptScannerJson } = await import('./schema.js')
      sweepCorruptScannerJson()
      expect(await readRaw(column)).toBeNull()
    })

    it.each([
      ['array instead of object', 'username_signals', '[1,2,3]'],
      ['quoted string', 'email_signals', '"oops"'],
      ['number', 'account_signals', '42'],
      ['malformed JSON', 'activity_signals', '{not json'],
    ])('nulls out object column with %s', async (_desc, column, raw) => {
      await writeRawDirect(column, raw)
      const { sweepCorruptScannerJson } = await import('./schema.js')
      sweepCorruptScannerJson()
      expect(await readRaw(column)).toBeNull()
    })

    it('preserves valid string arrays in string[] columns', async () => {
      await writeRawDirect('commercial_domains_custom', '["a.com","b.com"]')
      const { sweepCorruptScannerJson } = await import('./schema.js')
      sweepCorruptScannerJson()
      expect(await readRaw('commercial_domains_custom')).toBe('["a.com","b.com"]')
    })

    it('preserves valid object arrays in object[] columns', async () => {
      await writeRawDirect('commercial_keyword_lists', '[{"code":"x","label":"X","enabled":true,"score":10,"custom":null}]')
      const { sweepCorruptScannerJson } = await import('./schema.js')
      sweepCorruptScannerJson()
      expect(await readRaw('commercial_keyword_lists')).toBe('[{"code":"x","label":"X","enabled":true,"score":10,"custom":null}]')
    })

    it('preserves valid JSON objects in object columns', async () => {
      await writeRawDirect('username_signals', '{"hex":{"enabled":true,"score":30}}')
      const { sweepCorruptScannerJson } = await import('./schema.js')
      sweepCorruptScannerJson()
      expect(await readRaw('username_signals')).toBe('{"hex":{"enabled":true,"score":30}}')
    })

    it('leaves NULL columns untouched', async () => {
      db.default.prepare('INSERT INTO bot_scanner_config (instance_id) VALUES (?)').run(instanceId)
      const { sweepCorruptScannerJson } = await import('./schema.js')
      sweepCorruptScannerJson()
      expect(await readRaw('commercial_domains_custom')).toBeNull()
      expect(await readRaw('username_signals')).toBeNull()
    })

    it('is idempotent: a second sweep is a no-op on cleaned data', async () => {
      await writeRawDirect('commercial_domains_custom', '20')
      await writeRawDirect('username_signals', '[1,2,3]')
      const { sweepCorruptScannerJson } = await import('./schema.js')
      sweepCorruptScannerJson()
      sweepCorruptScannerJson()
      expect(await readRaw('commercial_domains_custom')).toBeNull()
      expect(await readRaw('username_signals')).toBeNull()
    })
  })

  describe('sweepCorruptScannerIntegers', () => {
    async function readRaw(column: string): Promise<unknown> {
      const rawDb = (await import('./index.js')).default
      const row = rawDb.prepare(`SELECT ${column} AS value FROM bot_scanner_config WHERE instance_id = ?`).get(instanceId) as { value: unknown }
      return row.value
    }

    async function writeRawInt(column: string, value: unknown) {
      const rawDb = (await import('./index.js')).default
      db.getOrCreateScannerConfig(instanceId)
      rawDb.prepare(`UPDATE bot_scanner_config SET ${column} = ? WHERE instance_id = ?`).run(value, instanceId)
    }

    it.each([
      ['timezone string in suspend_threshold', 'suspend_threshold', 'America/New_York'],
      ['timezone string in freeze_threshold', 'freeze_threshold', 'America/New_York'],
      ['timezone string in silence_threshold', 'silence_threshold', 'America/New_York'],
      ['text in max_account_age_days', 'max_account_age_days', 'oops'],
      ['text in interval_minutes', 'interval_minutes', 'five'],
    ])('nulls out %s', async (_desc, column, value) => {
      await writeRawInt(column, value)
      const { sweepCorruptScannerIntegers } = await import('./schema.js')
      sweepCorruptScannerIntegers()
      expect(await readRaw(column)).toBeNull()
    })

    it('preserves valid integer values', async () => {
      await writeRawInt('suspend_threshold', 95)
      await writeRawInt('max_account_age_days', 30)
      const { sweepCorruptScannerIntegers } = await import('./schema.js')
      sweepCorruptScannerIntegers()
      expect(await readRaw('suspend_threshold')).toBe(95)
      expect(await readRaw('max_account_age_days')).toBe(30)
    })

    it('leaves NULL columns untouched', async () => {
      db.getOrCreateScannerConfig(instanceId)
      const { sweepCorruptScannerIntegers } = await import('./schema.js')
      sweepCorruptScannerIntegers()
      expect(await readRaw('suspend_threshold')).toBeNull()
    })

    it('is idempotent: a second sweep is a no-op on cleaned data', async () => {
      await writeRawInt('suspend_threshold', 'America/New_York')
      const { sweepCorruptScannerIntegers } = await import('./schema.js')
      sweepCorruptScannerIntegers()
      sweepCorruptScannerIntegers()
      expect(await readRaw('suspend_threshold')).toBeNull()
    })
  })

  describe('areEnabledThresholdsOrdered', () => {
    it('accepts strictly increasing values when all enabled', async () => {
      const { areEnabledThresholdsOrdered } = await import('./scanner-config.js')
      expect(areEnabledThresholdsOrdered(70, true, 80, true, 90, true)).toBe(true)
      expect(areEnabledThresholdsOrdered(1, true, 2, true, 3, true)).toBe(true)
    })

    it('rejects freeze <= silence when both enabled', async () => {
      const { areEnabledThresholdsOrdered } = await import('./scanner-config.js')
      expect(areEnabledThresholdsOrdered(70, true, 70, true, 90, true)).toBe(false)
      expect(areEnabledThresholdsOrdered(80, true, 70, true, 90, true)).toBe(false)
    })

    it('rejects suspend <= freeze when both enabled', async () => {
      const { areEnabledThresholdsOrdered } = await import('./scanner-config.js')
      expect(areEnabledThresholdsOrdered(70, true, 80, true, 80, true)).toBe(false)
      expect(areEnabledThresholdsOrdered(70, true, 80, true, 75, true)).toBe(false)
    })

    it('ignores an out-of-order disabled freeze', async () => {
      const { areEnabledThresholdsOrdered } = await import('./scanner-config.js')
      // freeze=90 (off) > suspend=80 (on) — disabled freeze should not block
      expect(areEnabledThresholdsOrdered(70, true, 90, false, 80, true)).toBe(true)
      // freeze=7 (off) < silence=70 (on) — disabled freeze should not block
      expect(areEnabledThresholdsOrdered(70, true, 7, false, 95, true)).toBe(true)
    })

    it('ignores an out-of-order disabled silence', async () => {
      const { areEnabledThresholdsOrdered } = await import('./scanner-config.js')
      expect(areEnabledThresholdsOrdered(95, false, 80, true, 90, true)).toBe(true)
    })

    it('ignores an out-of-order disabled suspend', async () => {
      const { areEnabledThresholdsOrdered } = await import('./scanner-config.js')
      expect(areEnabledThresholdsOrdered(70, true, 80, true, 50, false)).toBe(true)
    })

    it('still enforces silence < suspend when freeze is disabled', async () => {
      const { areEnabledThresholdsOrdered } = await import('./scanner-config.js')
      expect(areEnabledThresholdsOrdered(80, true, 50, false, 70, true)).toBe(false)
      expect(areEnabledThresholdsOrdered(80, true, 50, false, 80, true)).toBe(false)
    })

    it('accepts any values when all disabled', async () => {
      const { areEnabledThresholdsOrdered } = await import('./scanner-config.js')
      expect(areEnabledThresholdsOrdered(95, false, 50, false, 30, false)).toBe(true)
    })
  })

  describe('normalizeThresholds', () => {
    it('returns input unchanged when already ordered and all enabled', async () => {
      const { normalizeThresholds } = await import('./scanner-config.js')
      expect(normalizeThresholds(70, true, 90, true, 95, true)).toEqual({ silence: 70, freeze: 90, suspend: 95 })
    })

    it('bumps an enabled freeze above silence using default when default suffices', async () => {
      const { normalizeThresholds } = await import('./scanner-config.js')
      expect(normalizeThresholds(70, true, 7, true, 95, true)).toEqual({ silence: 70, freeze: 90, suspend: 95 })
    })

    it('bumps an enabled suspend above an enabled freeze', async () => {
      const { normalizeThresholds } = await import('./scanner-config.js')
      expect(normalizeThresholds(91, true, 7, true, 50, true)).toEqual({ silence: 91, freeze: 92, suspend: 95 })
    })

    it('clamps a disabled freeze that sits above the enabled suspend', async () => {
      const { normalizeThresholds } = await import('./scanner-config.js')
      // user lowered suspend to 80; disabled freeze=90 needs to fit below
      expect(normalizeThresholds(70, true, 90, false, 80, true)).toEqual({ silence: 70, freeze: 79, suspend: 80 })
    })

    it('clamps a disabled freeze that sits below the enabled silence', async () => {
      const { normalizeThresholds } = await import('./scanner-config.js')
      expect(normalizeThresholds(70, true, 7, false, 95, true)).toEqual({ silence: 70, freeze: 71, suspend: 95 })
    })

    it('leaves an in-range disabled freeze alone', async () => {
      const { normalizeThresholds } = await import('./scanner-config.js')
      expect(normalizeThresholds(70, true, 85, false, 95, true)).toEqual({ silence: 70, freeze: 85, suspend: 95 })
    })

    it('clamps a disabled silence to sit below freeze', async () => {
      const { normalizeThresholds } = await import('./scanner-config.js')
      expect(normalizeThresholds(95, false, 80, true, 90, true)).toEqual({ silence: 79, freeze: 80, suspend: 90 })
    })

    it('clamps a disabled suspend to sit above freeze', async () => {
      const { normalizeThresholds } = await import('./scanner-config.js')
      expect(normalizeThresholds(70, true, 80, true, 50, false)).toEqual({ silence: 70, freeze: 80, suspend: 81 })
    })

    it('preserves disabled value when its position is already valid', async () => {
      const { normalizeThresholds } = await import('./scanner-config.js')
      // freeze off at 85, between silence 70 and suspend 95 — no change
      expect(normalizeThresholds(70, true, 85, false, 95, true).freeze).toBe(85)
    })

    it('clamps repaired values to 100', async () => {
      const { normalizeThresholds } = await import('./scanner-config.js')
      expect(normalizeThresholds(99, true, 50, true, 50, true).freeze).toBe(100)
    })

    it('handles multiple disabled thresholds together', async () => {
      const { normalizeThresholds, areEnabledThresholdsOrdered } = await import('./scanner-config.js')
      // all three off, weird values — result should be strictly ordered for safety
      const r = normalizeThresholds(70, false, 50, false, 30, false)
      expect(r.silence).toBeLessThan(r.freeze)
      expect(r.freeze).toBeLessThan(r.suspend)
      expect(areEnabledThresholdsOrdered(r.silence, true, r.freeze, true, r.suspend, true)).toBe(true)
    })
  })

  describe('threshold repair on load', () => {
    async function setRaw(
      silence: number | null, freeze: number | null, suspend: number | null,
      opts: { silenceOn?: boolean; freezeOn?: boolean; suspendOn?: boolean } = {},
    ) {
      const { silenceOn = true, freezeOn = true, suspendOn = true } = opts
      const rawDb = (await import('./index.js')).default
      db.getOrCreateScannerConfig(instanceId)
      rawDb.prepare(
        'UPDATE bot_scanner_config SET silence_threshold = ?, silence_enabled = ?, freeze_threshold = ?, freeze_enabled = ?, suspend_threshold = ?, suspend_enabled = ? WHERE instance_id = ?'
      ).run(silence, silenceOn ? 1 : 0, freeze, freezeOn ? 1 : 0, suspend, suspendOn ? 1 : 0, instanceId)
    }

    it('returns repaired thresholds when DB row has freeze <= silence', async () => {
      await setRaw(70, 7, 95)
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.silence_threshold).toBe(70)
      expect(config.freeze_threshold).toBe(90)
      expect(config.suspend_threshold).toBe(95)
    })

    it('returns repaired thresholds when DB row has suspend <= freeze', async () => {
      await setRaw(70, 85, 80)
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.silence_threshold).toBe(70)
      expect(config.freeze_threshold).toBe(85)
      expect(config.suspend_threshold).toBe(95)
    })

    it('returns repaired thresholds when NULL columns combined with bad value violate order', async () => {
      // silence NULL = default 70, freeze stored at 7 → freeze repaired to default 90, suspend NULL = default 95
      await setRaw(null, 7, null)
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.silence_threshold).toBe(70)
      expect(config.freeze_threshold).toBe(90)
      expect(config.suspend_threshold).toBe(95)
    })

    it('returns config that always satisfies the enabled-threshold ordering', async () => {
      const { areEnabledThresholdsOrdered } = await import('./scanner-config.js')
      await setRaw(85, 7, 50)
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(areEnabledThresholdsOrdered(
        config.silence_threshold, config.silence_enabled,
        config.freeze_threshold, config.freeze_enabled,
        config.suspend_threshold, config.suspend_enabled,
      )).toBe(true)
    })

    it('leaves valid stored thresholds unchanged on load', async () => {
      await setRaw(60, 75, 88)
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.silence_threshold).toBe(60)
      expect(config.freeze_threshold).toBe(75)
      expect(config.suspend_threshold).toBe(88)
    })

    it('falls back to default when suspend_threshold holds a non-integer (e.g. timezone string)', async () => {
      const rawDb = (await import('./index.js')).default
      db.getOrCreateScannerConfig(instanceId)
      rawDb.prepare('UPDATE bot_scanner_config SET suspend_threshold = ? WHERE instance_id = ?').run('America/New_York', instanceId)
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.suspend_threshold).toBe(95)
      expect(typeof config.suspend_threshold).toBe('number')
    })

    it('falls back to default when a misc_signals score is not a number', async () => {
      const rawDb = (await import('./index.js')).default
      db.getOrCreateScannerConfig(instanceId)
      rawDb.prepare('UPDATE bot_scanner_config SET misc_signals = ? WHERE instance_id = ?')
        .run(JSON.stringify({ suspiciousTlds: { enabled: true, score: 'oops' } }), instanceId)
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.misc_signals.suspiciousTlds.score).toBe(30)
    })

    it('does not block-repair when a disabled freeze sits above an enabled suspend', async () => {
      // freeze is OFF and 90 > suspend 80 — load should normalize freeze to fit
      // under suspend (not bump suspend), because the disabled threshold has
      // no behavioral effect and shouldn't dictate the enabled value.
      await setRaw(70, 90, 80, { freezeOn: false })
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.silence_threshold).toBe(70)
      expect(config.suspend_threshold).toBe(80)
      expect(config.freeze_enabled).toBe(false)
      expect(config.freeze_threshold).toBe(79)
    })
  })

  describe('getScannerScheduleSnapshot', () => {
    it('excludes an instance whose scanner is disabled', () => {
      db.updateScannerConfig(instanceId, { enabled: false })
      expect(db.getScannerScheduleSnapshot()).toEqual([])
    })

    it('excludes an instance in webhook-only mode (interval_enabled false)', () => {
      db.updateScannerConfig(instanceId, { enabled: true, interval_enabled: false })
      expect(db.getScannerScheduleSnapshot()).toEqual([])
    })

    it('includes an enabled, interval-enabled instance with its last_run_at and interval', () => {
      db.updateScannerConfig(instanceId, { enabled: true, interval_minutes: 15 })
      db.touchScannerLastRunAt(instanceId)
      const [entry] = db.getScannerScheduleSnapshot()
      expect(entry).toEqual({
        instance_id: instanceId,
        last_run_at: expect.any(Number),
        interval_minutes: 15,
      })
    })

    it('stores the finish time as last_run_at and keeps the listing time apart', () => {
      db.updateScannerConfig(instanceId, { enabled: true })
      db.touchScannerLastRunAt(instanceId, 1000)
      const config = db.getOrCreateScannerConfig(instanceId)
      expect(config.last_listed_at).toBe(1000)
      expect(config.last_run_at).toBeGreaterThan(1000)
      db.touchScannerLastRunAt(instanceId)
      expect(db.getOrCreateScannerConfig(instanceId).last_listed_at).toBe(1000)
    })

    it('defaults interval_minutes to 5 when unset', () => {
      db.updateScannerConfig(instanceId, { enabled: true })
      const [entry] = db.getScannerScheduleSnapshot()
      expect(entry.interval_minutes).toBe(5)
    })

    it('reports last_run_at as null for a never-run instance', () => {
      db.updateScannerConfig(instanceId, { enabled: true })
      const [entry] = db.getScannerScheduleSnapshot()
      expect(entry.last_run_at).toBeNull()
    })

    it("clamps interval_minutes to the instance's plan floor, like startScanner and buildScannerStatePayload do", async () => {
      const { setEntitlementsHook } = await import('../entitlements-hooks.js')
      db.updateScannerConfig(instanceId, { enabled: true, interval_minutes: 5 })
      setEntitlementsHook(() => ({
        scanIntervalFloorMinutes: 60, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: true,
          externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
      }))
      const [entry] = db.getScannerScheduleSnapshot()
      expect(entry.interval_minutes).toBe(60)
    })
  })
})
