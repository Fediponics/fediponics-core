import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('getPublicScannerProfile', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string
  const instanceUrl = 'https://profile.social'

  beforeEach(async () => {
    db = await getDb()
    const raw = db.default
    instanceId = globalThis.crypto.randomUUID()
    raw.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, instanceUrl, 'cid', 'csec')
  })

  it('returns null when public_scanner_profile is false (the default)', () => {
    expect(db.getPublicScannerProfile(instanceId, instanceUrl)).toBeNull()
  })

  it('does not list a signal added after the instance existed as the admin\'s choice', async () => {
    const { DEFAULT_USERNAME_SIGNALS } = await import('../../shared/scanner-signal-configs.js')
    const { hex: _hex, ...olderBaseline } = DEFAULT_USERNAME_SIGNALS
    db.default.prepare('INSERT INTO bot_scanner_config (instance_id, signal_baseline, public_scanner_profile) VALUES (?, ?, 1)')
      .run(instanceId, JSON.stringify({ username_signals: olderBaseline }))
    const current = db.getOrCreateScannerConfig(instanceId).username_signals
    db.updateScannerConfig(instanceId, { username_signals: { ...current, length: { enabled: false, score: 12 } } })

    const items = db.getPublicScannerProfile(instanceId, instanceUrl)!.sections.flatMap((s) => s.items.map((i) => i.key))
    expect(items).toEqual(['username_signals.length.enabled'])
  })

  it('returns a profile once public_scanner_profile is enabled', () => {
    db.updateScannerConfig(instanceId, { public_scanner_profile: true })
    const profile = db.getPublicScannerProfile(instanceId, instanceUrl)
    expect(profile).not.toBeNull()
    expect(profile!.instance_url).toBe(instanceUrl)
  })

  it('reflects the current scanner_enabled state', () => {
    db.updateScannerConfig(instanceId, { public_scanner_profile: true, enabled: true })
    expect(db.getPublicScannerProfile(instanceId, instanceUrl)!.scanner_enabled).toBe(true)

    db.updateScannerConfig(instanceId, { enabled: false })
    expect(db.getPublicScannerProfile(instanceId, instanceUrl)!.scanner_enabled).toBe(false)
  })

  it('returns no sections when every config value matches the defaults', () => {
    db.updateScannerConfig(instanceId, { public_scanner_profile: true })
    const profile = db.getPublicScannerProfile(instanceId, instanceUrl)!
    expect(profile.sections).toEqual([])
  })

  it('surfaces a changed scalar in the correct section', () => {
    // Default silence_threshold is 70. Changing it to 60 should appear in the Actions section.
    db.updateScannerConfig(instanceId, { public_scanner_profile: true, silence_threshold: 60 })
    const profile = db.getPublicScannerProfile(instanceId, instanceUrl)!
    const actions = profile.sections.find(s => s.label === 'Actions')
    expect(actions).toBeDefined()
    const item = actions!.items.find(i => i.key === 'silence_threshold')
    expect(item).toBeDefined()
    expect(item!.value).toBe(60)
    expect(item!.default_value).toBe(70)
  })

  it('does not include a scalar whose value still matches the default', () => {
    // silence_threshold defaults to 70 — setting it to 70 explicitly must not create a diff item.
    db.updateScannerConfig(instanceId, { public_scanner_profile: true, silence_threshold: 70 })
    const profile = db.getPublicScannerProfile(instanceId, instanceUrl)!
    const actions = profile.sections.find(s => s.label === 'Actions')
    expect(actions?.items.some(i => i.key === 'silence_threshold')).toBeFalsy()
  })

  it('surfaces a changed signal config score in the correct section', () => {
    const config = db.getOrCreateScannerConfig(instanceId)
    const signals = { ...config.username_signals, trailingDigits: { enabled: true, score: 99 } }
    db.updateScannerConfig(instanceId, { public_scanner_profile: true, username_signals: signals as typeof config.username_signals })

    const profile = db.getPublicScannerProfile(instanceId, instanceUrl)!
    const section = profile.sections.find(s => s.label === 'Username signals')
    expect(section).toBeDefined()
    const item = section!.items.find(i => i.key === 'username_signals.trailingDigits.score')
    expect(item).toBeDefined()
    expect(item!.value).toBe(99)
  })

  it('surfaces changed similar-username options', () => {
    const config = db.getOrCreateScannerConfig(instanceId)
    const similarUsername = { ...config.username_signals.similarUsername, minLength: 4, strictness: 'loose' as const }
    db.updateScannerConfig(instanceId, { public_scanner_profile: true, username_signals: { ...config.username_signals, similarUsername } })

    const items = db.getPublicScannerProfile(instanceId, instanceUrl)!.sections.find(s => s.label === 'Username signals')!.items
    expect(items.find(i => i.key === 'username_signals.similarUsername.minLength')).toMatchObject({ value: 4, default_value: 6 })
    expect(items.find(i => i.key === 'username_signals.similarUsername.strictness')).toMatchObject({ value: 'Loose', default_value: 'Normal' })
  })

  it('surfaces changed username-template options', () => {
    const config = db.getOrCreateScannerConfig(instanceId)
    const usernameTemplate = { ...config.username_signals.usernameTemplate, minTailLength: 10, prefixMatch: 'exact' as const, digitTails: false }
    db.updateScannerConfig(instanceId, { public_scanner_profile: true, username_signals: { ...config.username_signals, usernameTemplate } })

    const items = db.getPublicScannerProfile(instanceId, instanceUrl)!.sections.find(s => s.label === 'Username signals')!.items
    const item = (field: string) => items.find(i => i.key === `username_signals.usernameTemplate.${field}`)
    expect(item('minTailLength')).toMatchObject({ value: 10, default_value: 8 })
    expect(item('prefixMatch')).toMatchObject({ value: 'Exact prefix', default_value: 'Same prefix length' })
    expect(item('digitTails')).toMatchObject({ value: false, default_value: true })
    expect(item('hexTails')).toBeUndefined()
  })

  it('surfaces changed tiers on a non-username batch signal, under its own section and label', () => {
    const config = db.getOrCreateScannerConfig(instanceId)
    const sharedDisplayName = { ...config.account_signals.sharedDisplayName, matchTiers: [{ count: 2, score: 30 }] }
    db.updateScannerConfig(instanceId, { public_scanner_profile: true, account_signals: { ...config.account_signals, sharedDisplayName } })

    const items = db.getPublicScannerProfile(instanceId, instanceUrl)!.sections.find(s => s.label === 'Account signals')!.items
    expect(items.find(i => i.key === 'account_signals.sharedDisplayName.matchTiers'))
      .toMatchObject({ label: 'Shared display name match scores', value: '2+ others: 30', default_value: '1+ other: 15, 2+ others: 30' })
  })

  it('shows no tier change when the saved tiers equal the default ones', () => {
    const config = db.getOrCreateScannerConfig(instanceId)
    const usernameTemplate = { ...config.username_signals.usernameTemplate, matchTiers: [{ count: 4, score: 25 }, { count: 2, score: 13 }] }
    db.updateScannerConfig(instanceId, { public_scanner_profile: true, username_signals: { ...config.username_signals, usernameTemplate } })

    const items = db.getPublicScannerProfile(instanceId, instanceUrl)!.sections.find(s => s.label === 'Username signals')?.items ?? []
    expect(items.find(i => i.key === 'username_signals.usernameTemplate.matchTiers')).toBeUndefined()
  })

  it('surfaces changed match tiers instead of the score', () => {
    const config = db.getOrCreateScannerConfig(instanceId)
    const usernameTemplate = { ...config.username_signals.usernameTemplate, score: 40, matchTiers: [{ count: 3, score: 40 }, { count: 1, score: 5 }] }
    db.updateScannerConfig(instanceId, { public_scanner_profile: true, username_signals: { ...config.username_signals, usernameTemplate } })

    const items = db.getPublicScannerProfile(instanceId, instanceUrl)!.sections.find(s => s.label === 'Username signals')!.items
    expect(items.find(i => i.key === 'username_signals.usernameTemplate.matchTiers'))
      .toMatchObject({ value: '1+ other: 5, 3+ others: 40', default_value: '2+ others: 13, 4+ others: 25' })
    expect(items.find(i => i.key === 'username_signals.usernameTemplate.score')).toBeUndefined()
  })

  it('surfaces a changed IP signal with a human-readable label, not the raw signal key', () => {
    const config = db.getOrCreateScannerConfig(instanceId)
    const signals = { ...config.ip_signals, knownVpsHost: { enabled: true, score: 77 } }
    db.updateScannerConfig(instanceId, { public_scanner_profile: true, ip_signals: signals })

    const profile = db.getPublicScannerProfile(instanceId, instanceUrl)!
    const section = profile.sections.find(s => s.label === 'IP signals')
    expect(section).toBeDefined()
    const item = section!.items.find(i => i.key === 'ip_signals.knownVpsHost.score')
    expect(item).toBeDefined()
    expect(item!.value).toBe(77)
    // Regression guard: SIGNAL_GROUPS' ip_signals.labels map must stay in sync with
    // IpSignalsConfig — an unlabeled key silently falls back to the raw camelCase name.
    expect(item!.label).toBe('Known VPS/hosting provider score')
  })

  it('surfaces a custom TLD list as a words item in Email domain section', () => {
    db.updateScannerConfig(instanceId, {
      public_scanner_profile: true,
      suspicious_tlds_custom: ['.xyz', '.top'],
    })
    const profile = db.getPublicScannerProfile(instanceId, instanceUrl)!
    const section = profile.sections.find(s => s.label === 'Email domain')
    expect(section).toBeDefined()
    const item = section!.items.find(i => i.key === 'suspicious_tlds_custom')
    expect(item).toBeDefined()
    expect(item!.words).toEqual(['.xyz', '.top'])
  })

  it('does not include a custom list entry when the list is null or empty', () => {
    db.updateScannerConfig(instanceId, {
      public_scanner_profile: true,
      suspicious_tlds_custom: null,
    })
    const profile = db.getPublicScannerProfile(instanceId, instanceUrl)!
    expect(profile.sections.flatMap(s => s.items).some(i => i.key === 'suspicious_tlds_custom')).toBe(false)
  })

  it('surfaces a custom keyword group in the Custom keyword groups section', () => {
    const config = db.getOrCreateScannerConfig(instanceId)
    const group = {
      id: 'test-group',
      label: 'Test Group',
      enabled: true,
      score: 25,
      words: ['spam', 'promo'],
      targets: { displayName: true, bio: true, posts: false },
    }
    db.updateScannerConfig(instanceId, {
      public_scanner_profile: true,
      custom_keyword_groups: [...(config.custom_keyword_groups ?? []), group],
    })

    const profile = db.getPublicScannerProfile(instanceId, instanceUrl)!
    const section = profile.sections.find(s => s.label === 'Custom keyword groups')
    expect(section).toBeDefined()
    const enabledItem = section!.items.find(i => i.key === 'custom_keyword_groups.test-group.enabled')
    expect(enabledItem!.words).toEqual(['spam', 'promo'])
    const scoreItem = section!.items.find(i => i.key === 'custom_keyword_groups.test-group.score')
    expect(scoreItem!.value).toBe(25)
  })
})
