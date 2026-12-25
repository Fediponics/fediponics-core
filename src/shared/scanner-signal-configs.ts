import type { FraudBand, CountryEntry, UnconfirmedEmailBand, DecorativeBand, DomainAgeBand, IpCountBand, MxProviderEntry } from './scanner-defaults.js'
import {
  DEFAULT_EMAIL_FRAUD_BANDS, DEFAULT_IP_FRAUD_BANDS, DEFAULT_UNCONFIRMED_EMAIL_BANDS, DEFAULT_DECORATIVE_BANDS, DEFAULT_DOMAIN_AGE_BANDS,
  DEFAULT_IP_COUNT_BANDS, DEFAULT_COUNTRY_COUNT_BANDS,
  isFraudBandArray, isCountryEntryArray, isUnconfirmedEmailBandArray, isDecorativeBandArray, isDomainAgeBandArray, isIpCountBandArray, isMxProviderEntryArray,
  COUNTRY_SCORE_MIN, COUNTRY_SCORE_MAX,
} from './scanner-defaults.js'

export interface SignalCheck {
  enabled: boolean
  score: number
}

export interface StopForumSpamSignalCheck extends SignalCheck {
  useBlacklist: boolean  // when true, include frequency=255 auto-blacklist results
  hashEmail: boolean     // when true, look up an MD5 hash so the address itself is never sent
}

export interface BandedSignalCheck {
  enabled: boolean
  bands: FraudBand[]
}

// Batch-match tier: award `score` when at least `count` other accounts match.
export interface MatchTier {
  count: number
  score: number
}
export const MAX_MATCH_TIERS = 5
export const MATCH_TIER_COUNT_MAX = 50

export function isMatchTierArray(v: unknown): v is MatchTier[] {
  const inRange = (n: unknown, max: number) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= max
  return Array.isArray(v) && v.length >= 1 && v.length <= MAX_MATCH_TIERS && v.every((t) =>
    t !== null && typeof t === 'object' &&
    inRange((t as MatchTier).count, MATCH_TIER_COUNT_MAX) && inRange((t as MatchTier).score, 100))
}

export interface TieredSignalCheck extends SignalCheck {
  matchTiers?: MatchTier[] | null  // absent = MATCH_TIER_DEFAULTS scaled by score; null on save = reset
}

// Batch signals' default tiers: [count of other accounts, fraction of the signal's score].
// Large look-alike username clusters keep climbing past the full score.
export const MATCH_TIER_DEFAULTS = {
  similarUsername: [[2, 0.5], [4, 1], [8, 1.75], [15, 2.5]],
  usernameTemplate: [[2, 0.5], [4, 1]],
  // At score 30: matches similarUsername's 10/20 for small clusters, then 45/60.
  numberedUsername: [[2, 1 / 3], [4, 2 / 3], [8, 1.5], [15, 2]],
  sharedDisplayName: [[1, 0.5], [2, 1]],
  inviteRequestDuplicate: [[1, 0.5], [2, 1]],
  inviteRequestNearDuplicate: [[1, 0.5], [2, 1]],
  sharedMailbox: [[1, 0.5], [2, 1]],
  sharedEmailDomain: [[3, 0.5], [5, 1]],
  sharedSubnet: [[3, 0.5], [5, 1]],
} as const satisfies Record<string, readonly (readonly [number, number])[]>
export type MatchTierSignalKey = keyof typeof MATCH_TIER_DEFAULTS

export function isMatchTierSignal(key: string): key is MatchTierSignalKey {
  return Object.prototype.hasOwnProperty.call(MATCH_TIER_DEFAULTS, key)
}

// The score a match-tier signal ships with, which its default tiers derive from.
export function defaultMatchTierScore(key: MatchTierSignalKey): number {
  const groups: Record<string, { score: number }>[] = [
    DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_IP_SIGNALS,
  ] as unknown as Record<string, { score: number }>[]
  return groups.find((g) => key in g)![key].score
}

// Saved tiers when valid, else the signal's default tiers scaled by its score.
export function effectiveMatchTiers(check: { score: number; matchTiers?: unknown }, key: MatchTierSignalKey): MatchTier[] {
  if (isMatchTierArray(check.matchTiers)) return check.matchTiers
  return MATCH_TIER_DEFAULTS[key]
    .map(([count, fraction]) => ({ count, score: Math.min(100, Math.round(check.score * fraction)) }))
    .filter((t) => t.score >= 1)
}

// Highest score among the tiers `matches` reaches; tiers don't stack.
export function matchTierScore(tiers: readonly MatchTier[], matches: number): number {
  return Math.max(0, ...tiers.filter((t) => matches >= t.count).map((t) => t.score))
}

// strict: 1 edit · normal: 1, or 2 at 10+ letters · loose: 2, or 3 at 12+ letters.
export const SIMILAR_USERNAME_STRICTNESS = ['strict', 'normal', 'loose'] as const
export type SimilarUsernameStrictness = typeof SIMILAR_USERNAME_STRICTNESS[number]
export const SIMILAR_USERNAME_MIN_LENGTH_MIN = 4
export const SIMILAR_USERNAME_MIN_LENGTH_MAX = 12

export interface SimilarUsernameSignalCheck extends TieredSignalCheck {
  minLength: number                       // usernames shorter than this (digits/underscores ignored) are never compared
  strictness: SimilarUsernameStrictness
}

export function isValidSimilarUsernameMinLength(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= SIMILAR_USERNAME_MIN_LENGTH_MIN && (v as number) <= SIMILAR_USERNAME_MIN_LENGTH_MAX
}

export function isSimilarUsernameStrictness(v: unknown): v is SimilarUsernameStrictness {
  return (SIMILAR_USERNAME_STRICTNESS as readonly unknown[]).includes(v)
}

// Each option falls back to `fallback` on its own when missing or invalid.
export function withValidSimilarUsernameOptions(
  check: Partial<SimilarUsernameSignalCheck> | undefined,
  fallback: Pick<SimilarUsernameSignalCheck, 'minLength' | 'strictness' | 'matchTiers'>,
): SimilarUsernameSignalCheck {
  return {
    enabled: check?.enabled === true,
    score: typeof check?.score === 'number' ? check.score : 0,
    minLength: isValidSimilarUsernameMinLength(check?.minLength) ? check.minLength : fallback.minLength,
    strictness: isSimilarUsernameStrictness(check?.strictness) ? check.strictness : fallback.strictness,
    ...validMatchTiers(check?.matchTiers, fallback.matchTiers),
  }
}

// `{ matchTiers }` when `tiers` (or else `fallback`) is valid; `{}` leaves the
// score-derived tiers, and is what an explicit `null` (reset to default) gives.
export function validMatchTiers(tiers: unknown, fallback: MatchTier[] | null | undefined): { matchTiers?: MatchTier[] } {
  if (tiers === null) return {}
  const valid = isMatchTierArray(tiers) ? tiers : isMatchTierArray(fallback) ? fallback : null
  return valid ? { matchTiers: valid.map(({ count, score }) => ({ count, score })) } : {}
}

// length: prefixes of the same length group together · exact: only identical prefixes.
export const USERNAME_TEMPLATE_PREFIX_MATCH = ['length', 'exact'] as const
export type UsernameTemplatePrefixMatch = typeof USERNAME_TEMPLATE_PREFIX_MATCH[number]
export const USERNAME_TEMPLATE_MIN_TAIL_MIN = 6
export const USERNAME_TEMPLATE_MIN_TAIL_MAX = 16
export const USERNAME_TEMPLATE_MAX_PREFIX_MIN = 0
export const USERNAME_TEMPLATE_MAX_PREFIX_MAX = 10

export interface UsernameTemplateSignalCheck extends TieredSignalCheck {
  minTailLength: number                    // shortest random tail that counts
  maxPrefixLength: number                  // longest prefix before the tail
  prefixMatch: UsernameTemplatePrefixMatch
  hexTails: boolean                        // tails mixing digits and a–f letters
  digitTails: boolean                      // tails of digits only
}

export type UsernameTemplateOptions = Omit<UsernameTemplateSignalCheck, keyof SignalCheck>

const isIntIn = (min: number, max: number) => (v: unknown): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max
export const isValidTemplateMinTail = isIntIn(USERNAME_TEMPLATE_MIN_TAIL_MIN, USERNAME_TEMPLATE_MIN_TAIL_MAX)
export const isValidTemplateMaxPrefix = isIntIn(USERNAME_TEMPLATE_MAX_PREFIX_MIN, USERNAME_TEMPLATE_MAX_PREFIX_MAX)

export function isUsernameTemplatePrefixMatch(v: unknown): v is UsernameTemplatePrefixMatch {
  return (USERNAME_TEMPLATE_PREFIX_MATCH as readonly unknown[]).includes(v)
}

// Each option falls back to `fallback` on its own when missing or invalid.
export function withValidUsernameTemplateOptions(
  check: Partial<UsernameTemplateSignalCheck> | undefined,
  fallback: UsernameTemplateOptions,
): UsernameTemplateSignalCheck {
  const bool = (v: unknown, fb: boolean) => typeof v === 'boolean' ? v : fb
  return {
    enabled: check?.enabled === true,
    score: typeof check?.score === 'number' ? check.score : 0,
    minTailLength: isValidTemplateMinTail(check?.minTailLength) ? check.minTailLength : fallback.minTailLength,
    maxPrefixLength: isValidTemplateMaxPrefix(check?.maxPrefixLength) ? check.maxPrefixLength : fallback.maxPrefixLength,
    prefixMatch: isUsernameTemplatePrefixMatch(check?.prefixMatch) ? check.prefixMatch : fallback.prefixMatch,
    hexTails: bool(check?.hexTails, fallback.hexTails),
    digitTails: bool(check?.digitTails, fallback.digitTails),
    ...validMatchTiers(check?.matchTiers, fallback.matchTiers),
  }
}

export interface UsernameSignalsConfig {
  trailingDigits: SignalCheck // 6+ digits at end (score), 4+ (×0.72), 2+ (×0.32)
  digitRatio: SignalCheck     // >50% digits (score), >35% (×0.5)
  vowelRatio: SignalCheck     // <10% vowels (score), <20% (×0.48)
  hex: SignalCheck            // looks like UUID/hex
  length: SignalCheck         // >24 chars (score), >18 (×0.5)
  consonantRun: SignalCheck   // 5+ consonants in a row
  botPattern: SignalCheck     // FirstName_LastName or Name+NNxx templates
  similarUsername: SimilarUsernameSignalCheck // near-identical username elsewhere in this scan batch, scored by matchTiers
  usernameTemplate: UsernameTemplateSignalCheck // same prefix + random tail shape elsewhere in this scan batch, scored by matchTiers
  numberedUsername: TieredSignalCheck // same letters, different digits elsewhere in this scan batch, scored by matchTiers
}

export interface EmailSignalsConfig {
  disposableLocal: SignalCheck      // community disposable domain list (disposable-email-domains)
  disposableAlt: SignalCheck        // alternative community disposable domain list (disposable.github.io)
  disposableCustom: SignalCheck     // user-defined custom disposable domain list
  disposableAlias: SignalCheck      // known personal alias/forwarding services (Firefox Relay, Apple HME, SimpleLogin, addy.io, DuckDuckGo)
  notCommonProvider: SignalCheck    // not a well-known email provider
  noMx: SignalCheck                 // domain has no MX records
  mxDisposable: SignalCheck         // MX delegates to a disposable provider
  stopForumSpam: StopForumSpamSignalCheck  // found in Stop Forum Spam database
  gravatar: SignalCheck             // has Gravatar (negative/good signal — subtracted)
  spfMissing: SignalCheck           // domain has no SPF record
  spfPermissive: SignalCheck        // SPF allows all senders (+all / ?all)
  dmarcMissing: SignalCheck         // domain has no DMARC policy
  dmarcPolicyNone: SignalCheck            // DMARC p=none (monitoring only)
  domainUnreachable: SignalCheck    // domain doesn't respond on HTTPS
  domainNumbers: SignalCheck        // domain base has 2+ consecutive digits
  localDigits: SignalCheck          // local part: 6+ (score), 4+ (×0.67), 2+ (×0.33)
  localVowelRatio: SignalCheck      // local part has <10% vowels
  sharedMailbox: TieredSignalCheck  // same inbox (ignoring case, +tags, Gmail dots) as others in batch, scored by matchTiers
  sharedEmailDomain: TieredSignalCheck // uncommon email domain shared with others in batch, scored by matchTiers
}

export interface AccountSignalsConfig {
  earlyAvatar: SignalCheck          // avatar set within 1 min of creation
  earlyLinks: SignalCheck           // profile links added within 1 min (score per link; 4 min = ×0.42)
  earlyBio: SignalCheck             // bio added within 1 min
  bioRandomChars: SignalCheck       // bio has <10% vowels (looks random)
  bioConsonantRun: SignalCheck      // bio has 6+ consonant run
  botSelfReport: SignalCheck        // account self-identifies as a bot
  displayNameUrl: SignalCheck        // display name contains a URL
  displayNameCaps: SignalCheck       // display name is all-caps
  displayNameEmoji: SignalCheck      // display name has 5+ emoji
  displayNameBusiness: SignalCheck   // display name has entity suffix (Ltd, LLC, GmbH…)
  sharedDisplayName: TieredSignalCheck // same display name as others in batch, scored by matchTiers
  noDisplayName: SignalCheck         // no display name set
  profilePrice: SignalCheck         // profile/post contains price/currency pattern
  profilePhone: SignalCheck         // profile/post contains phone number
  profileBusinessEmoji: SignalCheck // profile/post contains business/commerce emoji
  bioContactInfo: SignalCheck       // bio bundles 2+ of {website, email, phone} (advertiser pattern)
  languageMismatch: SignalCheck     // bio language doesn't match instance language
  commercialPromo: SignalCheck      // bio/post contains cross-platform promo link (Shopify, etc.)
  profilePaymentLink: SignalCheck   // payment/fundraising domain anywhere in profile text (bio/name/posts)
  invisibleChars: SignalCheck       // bio/display name/post contains zero-width or bidi-override chars
}

export interface ActivitySignalsConfig {
  followingFast: SignalCheck       // >=40 follows in 1h (score), >300 in 24h (×0.75)
  earlyPost: SignalCheck           // first post <2 min (score), <10 min (×0.48)
  postRate: SignalCheck            // >10 posts in first hour (score), >20/hr (×0.71), >10/hr (×0.34)
  fastConfirmation: SignalCheck    // confirmed <5s (score), <15s (×0.48), <30s (×0.24), <60s (×0.08)
  inviteRequestShort: SignalCheck  // invite request text <10 chars
  inviteRequestTooShort: SignalCheck // invite request text 10–24 chars (short, low-effort)
  inviteRequestEmpty: SignalCheck  // no invite request text on an approval-required signup
  inviteRequestNoField: SignalCheck // invite request text on an open/closed-registration signup (the web form has no reason field, so it came via the API)
  inviteRequestPromoKeywords: SignalCheck // invite request contains promo keywords or a link
  inviteRequestRepeats: SignalCheck // repeated characters in invite request
  inviteRequestEqualsUsername: SignalCheck // invite request text matches the username (low-effort signup)
  inviteRequestDuplicate: TieredSignalCheck // identical invite request across batch, scored by matchTiers
  inviteRequestNearDuplicate: TieredSignalCheck // same skeleton (word-order/digit variant) across batch, scored by matchTiers
  inviteRequestBurst: SignalCheck  // identical invite request from a same-window signup burst (stacks with duplicate)
  firstFollowBskyBridgy: SignalCheck // first account followed is @bsky.brid.gy@bsky.brid.gy (Bluesky bridge)
}

export interface PostSignalsConfig {
  duplicatePosts: SignalCheck   // >50% of sampled posts are duplicates; for samples of 5 or fewer, any exact repeat counts
  hashtagSpam: SignalCheck      // avg >10 tags/post (score), >5 (×0.48)
  mentionSpam: SignalCheck      // avg >5 mentions/post (score), >2 (×0.48)
  paymentLink: SignalCheck      // post contains payment platform link
  urlOnly: SignalCheck          // >70% of posts contain only a URL
  burstPosting: SignalCheck     // 5+ posts in <2 min (score), <10 min (×0.48)
  strangerReplies: SignalCheck  // follows nobody but replies into 3+ distinct accounts' threads cold
  appNamedAfterUsername: SignalCheck // a sampled post's app name is the account's own username (per-account bot app)
}

export interface IpSignalsConfig {
  torExit: SignalCheck      // signup IP is a known Tor exit node
  // IP shared with N accounts in batch: power law (a=4.32, k=1.5) over account count, capped at ×3.33 of score (reached at 9 accounts)
  sharedIp: SignalCheck
  // other accounts in the batch on a different IP in the same IPv4 /24 or IPv6 /48, scored by matchTiers
  sharedSubnet: TieredSignalCheck
  knownVpsHost: SignalCheck // ISP/domain matches a well-known VPS/hosting provider, or AbuseIPDB usage type is Data Center/Web Hosting
  // signup IP is a mobile carrier network per IPQS/AbuseIPDB: bot infra runs on cheap VPS/proxy, not real mobile
  // connections, so this is weak real-person evidence (negative/good signal, subtracted). Off by default.
  mobileNetwork: SignalCheck
}

export interface IpqsEmailSignalsConfig {
  honeypot: SignalCheck
  spamTrap: SignalCheck
  disposable: SignalCheck
  fraudScore: BandedSignalCheck
  recentAbuse: SignalCheck
  leaked: SignalCheck
}

export interface IpqsIpSignalsConfig {
  bot: SignalCheck
  fraudScore: BandedSignalCheck
  proxy: SignalCheck
  vpn: SignalCheck
  recentAbuse: SignalCheck
  // defaultScore (may be negative/zero) applies to any country with no specific entry; null = no score for unlisted countries
  country: { enabled: boolean; entries: CountryEntry[]; defaultScore: number | null }
}

export interface MiscSignalsConfig {
  suspiciousTlds: SignalCheck
  commonTlds: SignalCheck
  subdomain: SignalCheck
  nightSignup: SignalCheck
  languageCheck: SignalCheck
  homoglyphMatching: { enabled: boolean }
  noAvatar: SignalCheck
  emptyBio: SignalCheck
  noHeader: SignalCheck
  noPosts: SignalCheck
  paymentDomains: SignalCheck
  commercialDomains: SignalCheck
  inviteChain: SignalCheck
  unconfirmedEmail: { enabled: boolean; bands: UnconfirmedEmailBand[] }
  // display name or bio/posts mostly written in a decorative Unicode font, scored by how decorative
  decorativeScript: { enabled: boolean; bands: DecorativeBand[] }
  // email domain registration age (from RDAP, when available); younger domains score higher
  domainAge: { enabled: boolean; bands: DomainAgeBand[] }
  // distinct IPs (IPv6 by /64) across the account's signup + login history; more IPs score higher
  multipleIps: { enabled: boolean; bands: IpCountBand[] }
  // distinct countries across the account's IPs, per the IP reputation vendor; costs a
  // vendor lookup per uncached extra IP (capped, see MAX_COUNTRY_LOOKUP_IPS/_PER_RUN)
  multipleCountries: { enabled: boolean; bands: IpCountBand[] }
  // admin-defined list of MX exchange hosts (e.g. transactional/bulk senders like Mailgun)
  // each with their own score, matched against the email domain's resolved MX records
  mxCustomProviders: { enabled: boolean; entries: MxProviderEntry[] }
}

export const DEFAULT_USERNAME_SIGNALS: UsernameSignalsConfig = {
  trailingDigits: { enabled: true, score: 25 },
  digitRatio: { enabled: true, score: 20 },
  vowelRatio: { enabled: true, score: 25 },
  hex: { enabled: true, score: 30 },
  length: { enabled: true, score: 12 },
  consonantRun: { enabled: true, score: 18 },
  botPattern: { enabled: true, score: 20 },
  similarUsername: { enabled: true, score: 20, minLength: 6, strictness: 'normal' },
  usernameTemplate: {
    enabled: true, score: 25, minTailLength: 6, maxPrefixLength: 6, prefixMatch: 'length', hexTails: true, digitTails: true,
  },
  numberedUsername: { enabled: true, score: 30 },
}

export const DEFAULT_EMAIL_SIGNALS: EmailSignalsConfig = {
  disposableLocal: { enabled: true, score: 45 },
  disposableAlt: { enabled: false, score: 45 },
  disposableCustom: { enabled: false, score: 45 },
  disposableAlias: { enabled: false, score: 10 },
  notCommonProvider: { enabled: true, score: 3 },
  noMx: { enabled: true, score: 10 },
  mxDisposable: { enabled: true, score: 45 },
  stopForumSpam: { enabled: false, score: 100, useBlacklist: false, hashEmail: true },
  gravatar: { enabled: false, score: 10 },
  spfMissing: { enabled: true, score: 10 },
  spfPermissive: { enabled: true, score: 20 },
  dmarcMissing: { enabled: true, score: 3 },
  dmarcPolicyNone: { enabled: true, score: 5 },
  domainUnreachable: { enabled: true, score: 3 },
  domainNumbers: { enabled: true, score: 10 },
  localDigits: { enabled: true, score: 15 },
  localVowelRatio: { enabled: true, score: 12 },
  sharedMailbox: { enabled: true, score: 40 },
  sharedEmailDomain: { enabled: true, score: 20 },
}

export const DEFAULT_ACCOUNT_SIGNALS: AccountSignalsConfig = {
  earlyAvatar: { enabled: true, score: 10 },
  earlyLinks: { enabled: true, score: 12 },
  earlyBio: { enabled: true, score: 8 },
  bioRandomChars: { enabled: true, score: 15 },
  bioConsonantRun: { enabled: true, score: 10 },
  botSelfReport: { enabled: true, score: 15 },
  displayNameUrl: { enabled: true, score: 12 },
  displayNameCaps: { enabled: true, score: 8 },
  displayNameEmoji: { enabled: true, score: 8 },
  displayNameBusiness: { enabled: true, score: 15 },
  sharedDisplayName: { enabled: true, score: 30 },
  noDisplayName: { enabled: true, score: 5 },
  profilePrice: { enabled: true, score: 12 },
  profilePhone: { enabled: true, score: 12 },
  profileBusinessEmoji: { enabled: true, score: 10 },
  bioContactInfo: { enabled: true, score: 25 },
  languageMismatch: { enabled: true, score: 30 },
  commercialPromo: { enabled: true, score: 45 },
  profilePaymentLink: { enabled: false, score: 20 },
  invisibleChars: { enabled: true, score: 25 },
}

export const DEFAULT_ACTIVITY_SIGNALS: ActivitySignalsConfig = {
  followingFast: { enabled: true, score: 50 },
  earlyPost: { enabled: true, score: 25 },
  postRate: { enabled: true, score: 35 },
  fastConfirmation: { enabled: true, score: 25 },
  inviteRequestShort: { enabled: true, score: 10 },
  inviteRequestTooShort: { enabled: true, score: 25 },
  inviteRequestEmpty: { enabled: true, score: 30 },
  inviteRequestNoField: { enabled: false, score: 30 },
  inviteRequestPromoKeywords: { enabled: true, score: 25 },
  inviteRequestRepeats: { enabled: true, score: 10 },
  inviteRequestEqualsUsername: { enabled: true, score: 20 },
  inviteRequestDuplicate: { enabled: true, score: 50 },
  inviteRequestNearDuplicate: { enabled: true, score: 30 },
  inviteRequestBurst: { enabled: true, score: 15 },
  firstFollowBskyBridgy: { enabled: true, score: 40 },
}

export const DEFAULT_POST_SIGNALS: PostSignalsConfig = {
  duplicatePosts: { enabled: true, score: 25 },
  hashtagSpam: { enabled: true, score: 25 },
  mentionSpam: { enabled: true, score: 25 },
  paymentLink: { enabled: true, score: 25 },
  urlOnly: { enabled: true, score: 20 },
  burstPosting: { enabled: true, score: 25 },
  strangerReplies: { enabled: true, score: 20 },
  appNamedAfterUsername: { enabled: true, score: 35 },
}

export const DEFAULT_IP_SIGNALS: IpSignalsConfig = {
  // Off until an admin turns it on: the lookup sends the signup IP to the Tor Project's DNS list.
  torExit: { enabled: false, score: 35 },
  sharedIp: { enabled: true, score: 30 },
  sharedSubnet: { enabled: true, score: 20 },
  knownVpsHost: { enabled: false, score: 25 },
  mobileNetwork: { enabled: false, score: 15 },
}

export const DEFAULT_IPQS_EMAIL_SIGNALS: IpqsEmailSignalsConfig = {
  honeypot: { enabled: false, score: 50 },
  spamTrap: { enabled: false, score: 40 },
  disposable: { enabled: false, score: 35 },
  fraudScore: { enabled: true, bands: DEFAULT_EMAIL_FRAUD_BANDS },
  recentAbuse: { enabled: false, score: 20 },
  leaked: { enabled: false, score: 2 },
}

export const DEFAULT_IPQS_IP_SIGNALS: IpqsIpSignalsConfig = {
  bot: { enabled: false, score: 35 },
  fraudScore: { enabled: true, bands: DEFAULT_IP_FRAUD_BANDS },
  proxy: { enabled: false, score: 15 },
  vpn: { enabled: false, score: 10 },
  recentAbuse: { enabled: false, score: 15 },
  country: { enabled: false, entries: [], defaultScore: null },
}

export const DEFAULT_MISC_SIGNALS: MiscSignalsConfig = {
  suspiciousTlds: { enabled: true, score: 30 },
  commonTlds: { enabled: true, score: 30 },
  subdomain: { enabled: true, score: 25 },
  nightSignup: { enabled: true, score: 35 },
  languageCheck: { enabled: true, score: 30 },
  homoglyphMatching: { enabled: true },
  noAvatar: { enabled: false, score: 10 },
  emptyBio: { enabled: false, score: 8 },
  noHeader: { enabled: false, score: 5 },
  noPosts: { enabled: false, score: 5 },
  paymentDomains: { enabled: true, score: 20 },
  commercialDomains: { enabled: true, score: 8 },
  inviteChain: { enabled: true, score: 20 },
  unconfirmedEmail: { enabled: false, bands: DEFAULT_UNCONFIRMED_EMAIL_BANDS },
  decorativeScript: { enabled: true, bands: DEFAULT_DECORATIVE_BANDS },
  domainAge: { enabled: false, bands: DEFAULT_DOMAIN_AGE_BANDS },
  multipleIps: { enabled: false, bands: DEFAULT_IP_COUNT_BANDS },
  multipleCountries: { enabled: false, bands: DEFAULT_COUNTRY_COUNT_BANDS },
  mxCustomProviders: { enabled: false, entries: [] },
}

// Merges a partial nested signal-group object onto a full base, one level
// deep within each sub-key too, so `{ country: { enabled: true } }` fills
// the missing `entries` from `base.country`. Without this, a partial
// write can leave an array field undefined, which downstream scoring
// calls .sort()/.find() on unconditionally — a crash.
export function mergeSignalGroup<T extends object>(base: T, partial: Partial<T> | null | undefined): T {
  if (!partial) return base
  const out = { ...base } as Record<string, unknown>
  const partialRec = partial as Record<string, unknown>
  const baseRec = base as Record<string, unknown>
  for (const key of Object.keys(partialRec)) {
    const p = partialRec[key]
    const b = baseRec[key]
    if (p !== null && typeof p === 'object' && !Array.isArray(p) && b !== null && typeof b === 'object' && !Array.isArray(b)) {
      out[key] = { ...(b as object), ...(p as object) }
    } else if (p !== undefined) {
      out[key] = p
    }
  }
  return out as T
}

// `defaults` with every check switched off, other fields (score, bands…) kept.
export function withAllDisabled<T extends object>(defaults: T): T {
  const out: Record<string, unknown> = {}
  for (const [key, check] of Object.entries(defaults)) out[key] = { ...(check as object), enabled: false }
  return out as T
}

// Stored values over the instance's baseline (the defaults it started with).
// A check in neither was added after the instance existed, so it stays off
// until an admin turns it on. A check no longer in `defaults` is dropped.
export function readSignalGroup<T extends object>(
  defaults: T, baseline: Partial<T> | null | undefined, stored: Partial<T> | null | undefined,
): T {
  const merged = mergeSignalGroup(mergeSignalGroup(withAllDisabled(defaults), baseline), stored) as Record<string, unknown>
  return Object.fromEntries(Object.keys(defaults).map((key) => [key, merged[key]])) as T
}

// JSON with object keys and array elements sorted, so a reordered bands or
// entries list compares equal to the original.
function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).sort().join(',')}]`
  if (v !== null && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return String(JSON.stringify(v))
}

// The entries in `next` whose value differs from `prev`, or null if none. A
// save stores only these, so a check the admin never touched stays unstored.
export function changedChecks(prev: object, next: object): Record<string, unknown> | null {
  const prevRec = prev as Record<string, unknown>
  const out = Object.fromEntries(Object.entries(next).filter(([key, value]) => stableStringify(value) !== stableStringify(prevRec[key])))
  return Object.keys(out).length > 0 ? out : null
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

type FieldCheck = (v: unknown) => boolean

// Builds a sanitized {enabled?, ...fields} object, keeping each sub-field on
// its own rather than requiring all valid before any is kept: a corrupt
// bands array shouldn't also discard a valid enabled/disabled customization.
function sanitizeCheckFields(v: unknown, fields: Record<string, FieldCheck>): Record<string, unknown> {
  if (!isPlainObject(v)) return {}
  const out: Record<string, unknown> = {}
  if ('enabled' in v && typeof v.enabled === 'boolean') out.enabled = v.enabled
  for (const [key, isValid] of Object.entries(fields)) {
    if (key in v && isValid(v[key])) out[key] = v[key]
  }
  return out
}

// The 1-100 bound matches applyIntInRange from before this consolidation
// — without it, an out-of-range score would skew the total risk score.
const isCheckScore: FieldCheck = (v) => typeof v === 'number' && v >= 1 && v <= 100
const isCountryDefaultScore: FieldCheck = (v) =>
  v === null || (typeof v === 'number' && v >= COUNTRY_SCORE_MIN && v <= COUNTRY_SCORE_MAX)

const sanitizeSignalCheck = (v: unknown) => sanitizeCheckFields(v, { score: isCheckScore })
const sanitizeBandedCheck = (v: unknown) => sanitizeCheckFields(v, { bands: isFraudBandArray })

// These three build a *sanitized* partial object, keeping only sub-fields
// that pass their own shape/range check. Deliberately field-level rather
// than whole-object accept/reject: an earlier atomic version let one bad
// sub-field silently discard every other customization in the group.
function includeIfNonEmpty(out: Record<string, unknown>, key: string, sanitized: Record<string, unknown>): void {
  if (Object.keys(sanitized).length > 0) out[key] = sanitized
}

export function sanitizeIpqsEmailSignals(o: unknown): Partial<IpqsEmailSignalsConfig> {
  if (!isPlainObject(o)) return {}
  const out: Record<string, unknown> = {}
  for (const key of ['honeypot', 'spamTrap', 'disposable', 'recentAbuse', 'leaked'] as const) {
    if (key in o) includeIfNonEmpty(out, key, sanitizeSignalCheck(o[key]))
  }
  if ('fraudScore' in o) includeIfNonEmpty(out, 'fraudScore', sanitizeBandedCheck(o.fraudScore))
  return out as Partial<IpqsEmailSignalsConfig>
}

export function sanitizeIpqsIpSignals(o: unknown): Partial<IpqsIpSignalsConfig> {
  if (!isPlainObject(o)) return {}
  const out: Record<string, unknown> = {}
  for (const key of ['bot', 'proxy', 'vpn', 'recentAbuse'] as const) {
    if (key in o) includeIfNonEmpty(out, key, sanitizeSignalCheck(o[key]))
  }
  if ('fraudScore' in o) includeIfNonEmpty(out, 'fraudScore', sanitizeBandedCheck(o.fraudScore))
  if ('country' in o) {
    includeIfNonEmpty(out, 'country', sanitizeCheckFields(o.country, { entries: isCountryEntryArray, defaultScore: isCountryDefaultScore }))
  }
  return out as Partial<IpqsIpSignalsConfig>
}

// Misc checks with an {enabled, score} shape.
const MISC_SCORED_CHECKS = [
  'suspiciousTlds', 'commonTlds', 'subdomain', 'nightSignup', 'languageCheck',
  'noAvatar', 'emptyBio', 'noHeader', 'noPosts', 'paymentDomains', 'commercialDomains', 'inviteChain',
] as const satisfies readonly (keyof MiscSignalsConfig)[]

// The other misc checks, with the fields each keeps beside `enabled`.
const MISC_STRUCTURED_CHECKS = {
  homoglyphMatching: {},
  unconfirmedEmail: { bands: isUnconfirmedEmailBandArray },
  decorativeScript: { bands: isDecorativeBandArray },
  domainAge: { bands: isDomainAgeBandArray },
  multipleIps: { bands: isIpCountBandArray },
  multipleCountries: { bands: isIpCountBandArray },
  mxCustomProviders: { entries: isMxProviderEntryArray },
} satisfies Partial<Record<keyof MiscSignalsConfig, Record<string, FieldCheck>>>

export function sanitizeMiscSignals(v: unknown): Partial<MiscSignalsConfig> {
  if (!isPlainObject(v)) return {}
  const out: Record<string, unknown> = {}
  for (const key of MISC_SCORED_CHECKS) {
    if (key in v) includeIfNonEmpty(out, key, sanitizeSignalCheck(v[key]))
  }
  for (const [key, fields] of Object.entries(MISC_STRUCTURED_CHECKS)) {
    if (key in v) includeIfNonEmpty(out, key, sanitizeCheckFields(v[key], fields))
  }
  return out as Partial<MiscSignalsConfig>
}
