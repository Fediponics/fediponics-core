// Pure validation/patch-building helpers for POST /api/scanner/config and
// its preview sibling. Split out of scanner-routes.ts since none of this
// depends on Express — it only transforms request bodies into a DB patch
// or an in-memory override.
import { MAX_ACCOUNT_AGE_DAYS_LIMIT } from './db/scanner-config-defaults.js'
import { updateScannerConfig, areEnabledThresholdsOrdered, normalizeThresholds } from './db/index.js'
import { DEFAULT_COMMERCIAL_KEYWORD_LISTS, CUSTOM_GROUP_SCORE_MIN } from '../shared/scanner-defaults.js'
import type { CommercialKeywordListConfig, CustomKeywordGroupConfig, CountryEntry, MxProviderEntry } from '../shared/scanner-defaults.js'
import type { ScannerConfig } from './db/scanner-config.js'
import type { IpqsIpSignalsConfig, MiscSignalsConfig, EmailSignalsConfig, UsernameSignalsConfig, TieredSignalCheck } from '../shared/scanner-signal-configs.js'
import {
  sanitizeIpqsEmailSignals, sanitizeIpqsIpSignals, sanitizeMiscSignals, mergeSignalGroup, withValidSimilarUsernameOptions, withValidUsernameTemplateOptions,
  isMatchTierSignal, validMatchTiers,
} from '../shared/scanner-signal-configs.js'
import { isValidRegexGroup } from '../shared/scanner-regex.js'

// Returns null when value equals the default, so the DB stores NULL and
// future default changes propagate to uncustomized settings.
export function stored<T extends boolean | number>(value: T, defaultValue: T): T | null {
  return value === defaultValue ? null : value
}

// Mutator helpers: only write to `patch` when the body field is the
// right type (and in range, for numbers).
export type AnyPatch = Record<string, boolean | number | null>
export function applyBool(patch: AnyPatch, value: unknown, key: string, defaultValue: boolean): void {
  if (typeof value === 'boolean') patch[key] = stored(value, defaultValue)
}
export function applyIntInRange(patch: AnyPatch, value: unknown, key: string, min: number, max: number, defaultValue: number): void {
  if (typeof value === 'number' && value >= min && value <= max) patch[key] = stored(value, defaultValue)
}

export function isValidTimezone(tz: string): boolean {
  try { Intl.DateTimeFormat(undefined, { timeZone: tz }); return true } catch { return false }
}

export function isValidSignalConfig(val: unknown): boolean {
  return (
    typeof val === 'object' && val !== null &&
    Object.values(val as object).every(
      (v) => typeof v === 'object' && v !== null &&
        typeof (v as Record<string, unknown>).enabled === 'boolean' &&
        typeof (v as Record<string, unknown>).score === 'number'
    )
  )
}

// hashEmail decides what is sent to Stop Forum Spam and useBlacklist how its
// answer scores, so a missing or non-boolean value keeps the stored choice
// rather than falling back to a default.
export function keepStoredStopForumSpamOptions(next: EmailSignalsConfig, stored: EmailSignalsConfig): EmailSignalsConfig {
  const sfs = next.stopForumSpam as Partial<EmailSignalsConfig['stopForumSpam']> | undefined
  if (!sfs) return { ...next, stopForumSpam: stored.stopForumSpam }
  return {
    ...next,
    stopForumSpam: {
      ...next.stopForumSpam,
      hashEmail: typeof sfs.hashEmail === 'boolean' ? sfs.hashEmail : stored.stopForumSpam.hashEmail,
      useBlacklist: typeof sfs.useBlacklist === 'boolean' ? sfs.useBlacklist : stored.stopForumSpam.useBlacklist,
    },
  }
}

export const CUSTOM_LIST_FIELDS = [
  'suspicious_tlds_custom', 'common_tlds_custom',
  'payment_domains_custom', 'commercial_domains_custom',
  'not_common_provider_custom', 'disposable_custom',
  'known_vps_host_keywords_custom', 'asn_blocklist_custom',
] as const

// All top-level custom-list fields gated by the customLists entitlement:
// CUSTOM_LIST_FIELDS plus custom_keyword_groups (needs its own validator).
// Shared by the save-time gate (scanner-routes.ts) and scoring-time strip
// (applyCustomListEntitlement). NOT included, each handled separately:
// misc_signals.mxCustomProviders (nested, not top-level) and
// commercial_keyword_lists (not all-or-nothing, see below).
export const ALL_CUSTOM_LIST_FIELDS = [...CUSTOM_LIST_FIELDS, 'custom_keyword_groups'] as const

export type ConfigPatch = Parameters<typeof updateScannerConfig>[1]

// null/undefined/empty array all clear the override (fall back to
// default); a non-empty array overwrites it. Empty must map to null, not
// `[]` — an empty override makes the check match nothing (or, for
// allow-lists like TLDs, flag everything).
export function applyStringArray(patch: ConfigPatch, body: Record<string, unknown>, key: string): void {
  if (!(key in body)) return
  const v = body[key]
  if (v === null || v === undefined) {
    ;(patch as Record<string, unknown>)[key] = null
  } else if (Array.isArray(v) && v.every((t) => typeof t === 'string')) {
    ;(patch as Record<string, unknown>)[key] = v.length > 0 ? v : null
  }
}

// Validates the (silence, freeze, suspend) triple against prevConfig and
// returns clamped/normalized values, so re-enabling a disabled threshold
// later won't trigger a load-time repair.
export function validateAndNormalizeThresholds(
  body: Record<string, unknown>,
  prevConfig: ScannerConfig,
): { error: string } | { normalized: { silence: number; freeze: number; suspend: number } } {
  const inRange = (n: unknown): n is number => typeof n === 'number' && n >= 1 && n <= 100
  const effSilence = inRange(body.silence_threshold) ? body.silence_threshold : prevConfig.silence_threshold
  const effFreeze = inRange(body.freeze_threshold) ? body.freeze_threshold : prevConfig.freeze_threshold
  const effSuspend = inRange(body.suspend_threshold) ? body.suspend_threshold : prevConfig.suspend_threshold
  const effSilenceOn = typeof body.silence_enabled === 'boolean' ? body.silence_enabled : prevConfig.silence_enabled
  const effFreezeOn = typeof body.freeze_enabled === 'boolean' ? body.freeze_enabled : prevConfig.freeze_enabled
  const effSuspendOn = typeof body.suspend_enabled === 'boolean' ? body.suspend_enabled : prevConfig.suspend_enabled
  if (!areEnabledThresholdsOrdered(effSilence, effSilenceOn, effFreeze, effFreezeOn, effSuspend, effSuspendOn)) {
    return { error: 'enabled thresholds must be in strict order: silence < freeze < suspend' }
  }
  return { normalized: normalizeThresholds(effSilence, effSilenceOn, effFreeze, effFreezeOn, effSuspend, effSuspendOn) }
}

type PendingRules = Pick<ScannerConfig, 'approve_enabled' | 'reject_enabled' | 'approve_threshold' | 'reject_threshold'>

// With both on, the approve score must sit below the reject score.
export function pendingThresholdError(c: PendingRules): string | null {
  return c.approve_enabled && c.reject_enabled && c.approve_threshold >= c.reject_threshold
    ? 'approve_threshold must be below reject_threshold' : null
}

// Checks the values that get saved: an out-of-range one is dropped, keeping `prev`'s.
export function validatePendingThresholds(body: Record<string, unknown>, prev: ScannerConfig): string | null {
  const pick = <T>(key: string, ok: (v: unknown) => v is T, fallback: T): T => ok(body[key]) ? body[key] : fallback
  const isBool = (v: unknown): v is boolean => typeof v === 'boolean'
  const inRange = (min: number, max: number) => (v: unknown): v is number => typeof v === 'number' && v >= min && v <= max
  return pendingThresholdError({
    approve_enabled: pick('approve_enabled', isBool, prev.approve_enabled),
    reject_enabled: pick('reject_enabled', isBool, prev.reject_enabled),
    approve_threshold: pick('approve_threshold', inRange(0, 99), prev.approve_threshold),
    reject_threshold: pick('reject_threshold', inRange(1, 100), prev.reject_threshold),
  })
}

const FLAT_SIGNAL_GROUPS = [
  'username_signals', 'email_signals', 'account_signals',
  'activity_signals', 'post_signals', 'ip_signals',
] as const
type FlatSignalGroup = typeof FLAT_SIGNAL_GROUPS[number]

// Merges each flat signal group in `body` onto `base`'s, so a body without
// some check (an older client, a partial API call) leaves it as it was rather
// than off. Shared by POST /config and /preview so the two can't drift.
export function mergeFlatSignalGroups(base: ScannerConfig, body: Record<string, unknown>): Partial<Pick<ScannerConfig, FlatSignalGroup>> {
  const out: Record<string, object> = {}
  for (const key of FLAT_SIGNAL_GROUPS) {
    if (key in body && isValidSignalConfig(body[key])) out[key] = { ...base[key], ...(body[key] as object) }
  }
  // Similar-username and template options aren't covered by isValidSignalConfig: an invalid one keeps the current value.
  const username = out.username_signals as UsernameSignalsConfig | undefined
  if (username) {
    const { similarUsername, usernameTemplate } = base.username_signals
    out.username_signals = {
      ...username,
      similarUsername: withValidSimilarUsernameOptions(username.similarUsername, similarUsername),
      usernameTemplate: withValidUsernameTemplateOptions(username.usernameTemplate, usernameTemplate),
    }
  }
  // Invalid match tiers keep the stored ones (or none); null resets to the default.
  for (const [key, group] of Object.entries(out) as [FlatSignalGroup, Record<string, TieredSignalCheck>][]) {
    const sent = body[key] as Record<string, TieredSignalCheck | undefined>
    for (const signalKey of Object.keys(group).filter(isMatchTierSignal)) {
      const { matchTiers: _drop, ...check } = group[signalKey]
      const stored = (base[key] as unknown as Record<string, TieredSignalCheck | undefined>)[signalKey]?.matchTiers
      group[signalKey] = { ...check, ...validMatchTiers(sent[signalKey] ? sent[signalKey].matchTiers : stored, stored) }
    }
  }
  return out as Partial<Pick<ScannerConfig, FlatSignalGroup>>
}

function dedupeCountryEntries(entries: CountryEntry[]): CountryEntry[] {
  return [...new Map(entries.map((e) => [e.code, e])).values()]
}

// Applied after validation, before write: only ipqs_ip_signals needs
// this, since country.entries is keyed (by code) rather than an ordered
// tier list like fraud-score bands.
export function normalizeIpqsIpSignals(v: Partial<IpqsIpSignalsConfig>): Partial<IpqsIpSignalsConfig> {
  if (!v.country?.entries) return v
  return { ...v, country: { ...v.country, entries: dedupeCountryEntries(v.country.entries) } }
}

function dedupeMxProviderEntries(entries: MxProviderEntry[]): MxProviderEntry[] {
  return [...new Map(entries.map((e) => [e.host.toLowerCase().trim(), { ...e, host: e.host.toLowerCase().trim() }])).values()]
}

// Same keyed-array dedup as normalizeIpqsIpSignals, keyed by lowercased host.
export function normalizeMiscSignals(v: Partial<MiscSignalsConfig>): Partial<MiscSignalsConfig> {
  if (!v.mxCustomProviders?.entries) return v
  return { ...v, mxCustomProviders: { ...v.mxCustomProviders, entries: dedupeMxProviderEntries(v.mxCustomProviders.entries) } }
}

// Nested-shape signal groups, each with its own sanitize function (shapes
// differ from the flat {enabled, score} check), plus an optional
// post-sanitize normalize step. Single source of truth for POST /config
// and /preview so the two paths can't drift.
export const NESTED_SIGNAL_GROUPS = [
  { key: 'ipqs_email_signals', sanitize: sanitizeIpqsEmailSignals, normalize: (v: object) => v },
  { key: 'ipqs_ip_signals', sanitize: sanitizeIpqsIpSignals, normalize: (v: object) => normalizeIpqsIpSignals(v as Partial<IpqsIpSignalsConfig>) },
  { key: 'misc_signals', sanitize: sanitizeMiscSignals, normalize: (v: object) => normalizeMiscSignals(v as Partial<MiscSignalsConfig>) },
] as const satisfies ReadonlyArray<{
  key: 'ipqs_email_signals' | 'ipqs_ip_signals' | 'misc_signals'
  sanitize: (v: unknown) => object
  normalize: (v: object) => object
}>

// Merges a request body's nested signal group onto `base`: invalid
// sub-fields drop one at a time via `sanitize` rather than invalidating
// the whole group, and array fields always fill in from `base` since
// buildScoringOptions calls .sort()/.find() on them unconditionally.
export function resolveNestedSignalGroup(entry: typeof NESTED_SIGNAL_GROUPS[number], base: object, bodyValue: unknown): object {
  return entry.normalize(mergeSignalGroup(base, entry.sanitize(bodyValue)))
}

export function isValidCommercialKeywordLists(v: unknown): v is CommercialKeywordListConfig[] | null {
  if (v === null) return true
  return Array.isArray(v) && v.every((l) =>
    typeof l === 'object' && l !== null &&
    typeof l.code === 'string' && typeof l.label === 'string' &&
    typeof l.enabled === 'boolean' && typeof l.score === 'number' &&
    (l.custom === null || (Array.isArray(l.custom) && l.custom.every((w: unknown) => typeof w === 'string')))
  )
}

const BUILT_IN_COMMERCIAL_KEYWORD_CODES = new Set(DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => l.code))

// commercial_keyword_lists isn't all-or-nothing: built-in lists (en/vi/ru)
// have real default words, so an ungated caller can still toggle/score them;
// only custom overrides are gated. A non-built-in code has no defaults, so
// it's dropped entirely rather than left with nothing to score against.
// Used at read/scoring time, always derived fresh from what's stored. NOT
// used at save time, see applyBuiltInCommercialKeywordListChanges below.
export function restrictToBuiltInCommercialKeywordLists(lists: CommercialKeywordListConfig[] | null): CommercialKeywordListConfig[] | null {
  if (lists === null) return null
  return lists
    .filter((l) => BUILT_IN_COMMERCIAL_KEYWORD_CODES.has(l.code))
    .map((l) => (l.custom === null ? l : { ...l, custom: null }))
}

// Save-time counterpart for an ungated caller. The client only ever sees the
// already-restricted GET view, so trusting its submission as the new source
// of truth (like a read does) would silently delete real custom
// overrides/non-built-in lists on every save. Instead this starts from
// what's stored and only applies the one change an ungated caller can
// actually make: a built-in list's enabled/score. Everything else, custom
// overrides included, passes through untouched.
export function applyBuiltInCommercialKeywordListChanges(
  stored: CommercialKeywordListConfig[] | null,
  submitted: CommercialKeywordListConfig[] | null,
): CommercialKeywordListConfig[] | null {
  // Nothing on record yet to protect; same restriction as a read.
  if (stored === null) return restrictToBuiltInCommercialKeywordLists(submitted)
  if (submitted === null) return stored
  const submittedByCode = new Map(submitted.map((l) => [l.code, l]))
  return stored.map((l) => {
    if (!BUILT_IN_COMMERCIAL_KEYWORD_CODES.has(l.code)) return l
    const s = submittedByCode.get(l.code)
    if (!s) return l
    return { ...l, enabled: s.enabled, score: s.score }
  })
}

export function isValidCustomKeywordGroups(v: unknown): v is CustomKeywordGroupConfig[] | null {
  if (v === null) return true
  return Array.isArray(v) && v.every((g) =>
    typeof g === 'object' && g !== null &&
    typeof g.id === 'string' && typeof g.label === 'string' &&
    typeof g.enabled === 'boolean' && typeof g.score === 'number' &&
    // 1..100 adds per match; CUSTOM_GROUP_SCORE_MIN..-1 subtracts (an "allow list").
    ((g.score >= 1 && g.score <= 100) || (g.score >= CUSTOM_GROUP_SCORE_MIN && g.score <= -1)) &&
    Array.isArray(g.words) && g.words.every((w: unknown) => typeof w === 'string') &&
    (g.wordBoundary === undefined || typeof g.wordBoundary === 'boolean') &&
    (g.useRegex === undefined || typeof g.useRegex === 'boolean') &&
    // Regex mode is validated here, not just in the editor: a bad, oversized,
    // or too-complex-when-combined pattern must never reach storage, since
    // compileRegexGroup's scan-time fallback (skip invalid lines / drop the
    // whole group) is a defense-in-depth backstop, not the primary gate.
    (!g.useRegex || isValidRegexGroup(g.words))
  )
}

// Applies body fields to a copy of baseConfig for the preview endpoint.
// Assigns values directly (no stored() null-for-default) so unsaved
// values still take effect, with no DB write.
//
// IMPORTANT: any new scoring-relevant field added to POST /config must
// also be applied here, or "Dry run (unsaved changes)" silently ignores it.
export function buildPreviewConfig(
  body: Record<string, unknown>,
  baseConfig: ScannerConfig,
): ScannerConfig | { error: string } {
  const t = validateAndNormalizeThresholds(body, baseConfig)
  if ('error' in t) return t

  const c = { ...baseConfig }
  const target = c as Record<string, unknown>
  const setBool = (key: string): void => {
    if (typeof body[key] === 'boolean') target[key] = body[key]
  }

  c.silence_threshold = t.normalized.silence
  c.freeze_threshold = t.normalized.freeze
  c.suspend_threshold = t.normalized.suspend
  setBool('silence_enabled'); setBool('freeze_enabled'); setBool('suspend_enabled'); setBool('reject_enabled'); setBool('approve_enabled')
  if (typeof body.reject_threshold === 'number' && body.reject_threshold >= 1 && body.reject_threshold <= 100)
    c.reject_threshold = body.reject_threshold
  if (typeof body.approve_threshold === 'number' && body.approve_threshold >= 0 && body.approve_threshold <= 99)
    c.approve_threshold = body.approve_threshold
  const pendingError = pendingThresholdError(c)
  if (pendingError) return { error: pendingError }

  if (typeof body.max_account_age_days === 'number' && body.max_account_age_days >= 1 && body.max_account_age_days <= MAX_ACCOUNT_AGE_DAYS_LIMIT)
    c.max_account_age_days = body.max_account_age_days

  if ('timezone' in body) {
    const tz = (body.timezone ?? null) as string | null
    if (tz === null || isValidTimezone(tz)) c.timezone = tz
  }

  for (const key of CUSTOM_LIST_FIELDS) {
    if (!(key in body)) continue
    const v = body[key]
    if (v === null || v === undefined) target[key] = null
    else if (Array.isArray(v) && v.every((s) => typeof s === 'string')) target[key] = v.length > 0 ? v : null
  }

  if ('commercial_keyword_lists' in body) {
    const v = (body.commercial_keyword_lists ?? null) as unknown
    if (isValidCommercialKeywordLists(v)) c.commercial_keyword_lists = v
  }
  if ('custom_keyword_groups' in body) {
    const v = (body.custom_keyword_groups ?? null) as unknown
    if (isValidCustomKeywordGroups(v)) c.custom_keyword_groups = v
  }

  Object.assign(c, mergeFlatSignalGroups(c, body))
  for (const entry of NESTED_SIGNAL_GROUPS) {
    if (entry.key in body) target[entry.key] = resolveNestedSignalGroup(entry, target[entry.key] as object, body[entry.key])
  }

  return keepSavedLookupLimits(c, baseConfig)
}

// A preview may send Registrant data only where the saved settings already
// do: it can turn a third-party lookup off or hash more, never the reverse.
function keepSavedLookupLimits(preview: ScannerConfig, saved: ScannerConfig): ScannerConfig {
  const out = { ...preview }
  if (preview.email_signals && saved.email_signals) {
    const email = keepStoredStopForumSpamOptions(preview.email_signals, saved.email_signals)
    const savedSfs = saved.email_signals.stopForumSpam
    out.email_signals = {
      ...email,
      stopForumSpam: {
        ...email.stopForumSpam,
        enabled: savedSfs.enabled && email.stopForumSpam.enabled === true,
        hashEmail: savedSfs.hashEmail || email.stopForumSpam.hashEmail,
      },
      gravatar: { ...email.gravatar, enabled: saved.email_signals.gravatar.enabled && email.gravatar?.enabled === true },
    }
  }
  if (preview.ip_signals && saved.ip_signals) {
    out.ip_signals = {
      ...preview.ip_signals,
      torExit: { ...preview.ip_signals.torExit, enabled: saved.ip_signals.torExit.enabled && preview.ip_signals.torExit?.enabled === true },
    }
  }
  return out
}
