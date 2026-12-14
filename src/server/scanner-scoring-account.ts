import { franc } from 'franc'
import { ISO6393_TO_6391 } from './scanner-constants.js'
import { DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_DOMAINS, DEFAULT_COMMERCIAL_KEYWORD_LISTS } from '../shared/scanner-defaults.js'
import type { CustomKeywordGroupTargets } from '../shared/scanner-defaults.js'
import { normalizeForMatching, normalizeKeepCase, makeDualMatcher, buildKeywordPattern, INVISIBLE_CHARS_DETECT_RE, decorativeScriptStats, DECORATIVE_MIN_LETTERS } from '../shared/scanner-text-normalize.js'
import { compileRegexGroup, type CompiledKeywordPattern } from '../shared/scanner-regex.js'
import type { AdminAccount, MastodonStatus, ScoringOptions } from './scanner-types.js'
import { effectiveMatchTiers, matchTierScore } from '../shared/scanner-signal-configs.js'
import type { AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig } from '../shared/scanner-signal-configs.js'
import { createSignalTally, type SignalScore, type SignalTally } from './scanner-signal-tally.js'

const HTML_ENTITIES: Record<string, string> = {
  '&quot;': '"', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&apos;': "'", '&nbsp;': ' ',
}

// True when the account has actually set this image — Mastodon serves a
// default asset whose path contains "/missing." when it hasn't.
export function hasProfileImage(url: string | null | undefined): boolean {
  return Boolean(url) && !url!.includes('/missing.')
}

export function cleanHtml(html: string | null | undefined): string {
  if (!html) return ''
  return html
    .replace(/<br\s*\/?>|<\/p>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    // Strip Mastodon-style @mentions but not email addresses (require non-word/start before @)
    .replace(/(^|[^\w@])@[a-z0-9_]+(@[a-z0-9._-]+)?/gi, '$1')
    .replace(/&[#a-zA-Z0-9]+;/g, (e) => HTML_ENTITIES[e] ?? e)
    .replace(/\s+/g, ' ')
    .trim()
}

// Renders a whole-hours period as days when it divides evenly, otherwise hours.
function formatHoursPeriod(hours: number): string {
  if (hours % 24 === 0) {
    const days = hours / 24
    return `${days} day${days === 1 ? '' : 's'}`
  }
  return `${hours} hour${hours === 1 ? '' : 's'}`
}

// Hostname-anchored: matches "paypal.com" and "https://paypal.com/x" but not "thepaypal.com".
// Null for an empty list. /g because makeDualMatcher.match() requires it.
export function buildDomainRegex(domains: readonly string[]): RegExp | null {
  if (!domains.length) return null
  const escaped = domains.map((d) => d.replace(/\./g, '\\.'))
  return new RegExp(`(?:^|[^\\w.-])(?:${escaped.join('|')})(?:$|[^\\w])`, 'gi')
}

const PAYMENT_DOMAINS_RE = buildDomainRegex(DEFAULT_PAYMENT_DOMAINS)
const COMMERCIAL_DOMAINS_RE = buildDomainRegex(DEFAULT_COMMERCIAL_DOMAINS)

// Business-entity suffixes. Dotted forms (Co., S.A., B.V., S.R.L.) need their
// own regex because \b doesn't compose with trailing punctuation.
const BUSINESS_PLAIN = /\b(?:ltd|llc|inc|corp|gmbh|pty|ag|plc)\b/i
const BUSINESS_DOTTED = /(?:^|[\s,(])(?:co|s\.?a|b\.?v|s\.?r\.?l)\.(?=\s|,|$|\))/i

const marker = (homoglyph: boolean): string => (homoglyph ? ' (homoglyph)' : '')

// Identical invite requests created this far apart still count as a "burst".
const INVITE_BURST_WINDOW_MS = 30 * 60 * 1000
// A reason needs enough substance before sharing it counts as a
// duplicate/burst signal, or generic phrases ("I want to join") would flag.
const INVITE_DUPLICATE_MIN_LEN = 25
const INVITE_DUPLICATE_MIN_TOKENS = 4
// Promotional/spam keywords spammers drop into the only free-text field they get
// at signup. Matched against the normalized (homoglyph-folded) request text.
const INVITE_PROMO_RE = new RegExp(
  '\\b(' + [
    'seo', 'forex', 'casino', 'crypto', 'bitcoin', 'nft', 'airdrop', 'loans?',
    'viagra', 'cialis', 'escorts?', 'betting', 'gambling', 'investments?',
    'cheap', 'discount', 'coupon', 'promo', 'backlinks?', 'buy\\s+followers',
    'followers?\\s+for\\s+sale',
  ].join('|') + ')\\b',
  'i',
)
const INVITE_URL_RE = /https?:\/\/|www\.[a-z0-9-]|\bt\.me\/|\b[a-z0-9-]+\.(?:com|net|org|io|xyz|ru|cn|shop|store|link|click|info|biz|top|online|site)\b/i

// Phone-shaped sequences: a separated form, OR an unbroken 9-11 digit run
// with a phone marker (leading + or 0) like "0902673544". The marker
// requirement keeps a bare ID/order-number/timestamp from matching.
const PHONE_RE = /(?<!\d)(?:(?:\+\d{1,3}[\s.-])?\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{3,4}|(?:\+\d|0)\d{8,10})(?!\d)/
// Contact-block detection: a self-promoting bio bundles several ways to
// reach it (site + email + phone). One alone is common; two+ is the
// advertiser fingerprint. The bare-domain match is guarded against also
// firing on an email's domain half.
const BIO_URL_RE = /https?:\/\/[^\s]+|(?:^|[^\w@.])(?:www\.)?[a-z0-9-]+\.(?:com|net|org|io|xyz|ru|cn|shop|store|link|click|info|biz|top|online|site|me|co|app)\b/i
const BIO_EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i

// 'unknown' when /api/v1/instance couldn't be read, so neither mode-specific
// signal fires on a guess.
import type { RegistrationMode } from '../shared/registration-mode.js'
export type { RegistrationMode }

export interface InviteRequestBatch {
  // The "empty request" signal fires only under 'approval', and "reason with no
  // reason field" only under 'open'/'closed' (the web form has no field there).
  registrationMode: RegistrationMode
  // Keyed by the exact normalized request → cluster size and creation span.
  exact: Map<string, { count: number; minTime: number; maxTime: number }>
  // Keyed by the request "skeleton" (sorted word tokens, number-only tokens
  // dropped) → count, so word-order/number variants of one template collapse
  // together.
  skeleton: Map<string, number>
}

interface InviteRequestKeys { exact: string; skeleton: string; tokenCount: number }

// Build lookup keys from already-normalized text. Split out so the scorer can
// reuse the `req` it already normalized instead of normalizing a second time.
function inviteRequestKeysFromNormalized(normalized: string): InviteRequestKeys | null {
  const exact = normalized.trim()
  if (!exact) return null
  // \p{L}/\p{N} keep this script-agnostic: a [^a-z0-9] class would strip every
  // non-Latin alphabet (Cyrillic, Greek, CJK, Arabic…) and leave an empty
  // skeleton, silently disabling near-duplicate detection on those instances.
  const tokens = exact
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0 && !/^\p{N}+$/u.test(t))
  return { exact, skeleton: tokens.length ? [...tokens].sort().join(' ') : '', tokenCount: tokens.length }
}

// Build the exact/skeleton lookup keys for one invite request, or null when the
// normalized text is empty. Exported so the batch builder and the scorer derive
// keys identically.
export function inviteRequestKeys(text: string): InviteRequestKeys | null {
  return inviteRequestKeysFromNormalized(normalizeForMatching(text))
}

// Whether a reason carries enough substance to participate in cross-account
// duplicate/near-duplicate/burst clustering (see INVITE_DUPLICATE_MIN_* above).
function isSubstantialInvite(keys: InviteRequestKeys): boolean {
  return keys.exact.length >= INVITE_DUPLICATE_MIN_LEN && keys.tokenCount >= INVITE_DUPLICATE_MIN_TOKENS
}

// Pre-aggregate invite-request clusters across a scan batch so the per-account
// scorer can flag duplicates/near-duplicates/bursts in O(1).
export function buildInviteRequestBatch(accounts: AdminAccount[], registrationMode: RegistrationMode): InviteRequestBatch {
  const batch: InviteRequestBatch = { registrationMode, exact: new Map(), skeleton: new Map() }
  for (const a of accounts) addInviteRequest(batch, a)
  return batch
}

// `batch` plus one more account, leaving `batch` untouched.
export function withInviteRequest(batch: InviteRequestBatch, account: AdminAccount): InviteRequestBatch {
  const copy = { ...batch, exact: new Map(batch.exact), skeleton: new Map(batch.skeleton) }
  addInviteRequest(copy, account)
  return copy
}

// Replaces entries rather than mutating, so withInviteRequest copies stay independent.
function addInviteRequest({ exact, skeleton }: InviteRequestBatch, a: AdminAccount): void {
  if (!a.invite_request) return
  const keys = inviteRequestKeys(a.invite_request)
  // Only substantial reasons are clustered; this is what keeps common short
  // phrases from registering as duplicates/near-duplicates/bursts.
  if (!keys || !isSubstantialInvite(keys)) return
  const t = new Date(a.account.created_at).getTime()
  const e = exact.get(keys.exact)
  exact.set(keys.exact, e
    ? { count: e.count + 1, minTime: Math.min(e.minTime, t), maxTime: Math.max(e.maxTime, t) }
    : { count: 1, minTime: t, maxTime: t })
  if (keys.skeleton) skeleton.set(keys.skeleton, (skeleton.get(keys.skeleton) ?? 0) + 1)
}

// Case- and separator-insensitive, so "americo_koch" matches "Americo Koch".
function appNameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[\s_.-]+/g, '')
}

// Real clients, so a user named after one (@web posting from Mastodon's "Web") isn't flagged.
const KNOWN_CLIENT_APP_KEYS = new Set([
  'web', 'mastodon', 'elk', 'tusky', 'phanpy', 'ivory', 'icecubes', 'mona', 'toot', 'megalodon', 'fedilab',
  'moshidon', 'trunks', 'mammoth', 'pinafore', 'semaphore', 'tuba', 'tokodon', 'whalebird', 'feditext',
  'subwaytooter', 'woolly', 'buffer', 'sengi', 'mastodeck', 'fedica', 'ifttt', 'zapier', 'openvibe', 'tootdeck',
].map(appNameKey))

const EMPTY_INVITE_BATCH: InviteRequestBatch = { registrationMode: 'unknown', exact: new Map(), skeleton: new Map() }

export function scoreAccountSignals(params: {
  account: AdminAccount
  posts: MastodonStatus[]
  instanceLanguage: string | null
  timezone: string | null
  opts: ScoringOptions
  accountSignalConfig: AccountSignalsConfig
  activitySignalConfig: ActivitySignalsConfig
  postSignalConfig: PostSignalsConfig
  firstFollowing: { acct: string } | null
  seenDisplayNames: Map<string, number>
  inviteBatch?: InviteRequestBatch
}): SignalScore {
  const {
    account, posts, instanceLanguage, timezone, opts,
    accountSignalConfig, activitySignalConfig, postSignalConfig, firstFollowing, seenDisplayNames,
    inviteBatch = EMPTY_INVITE_BATCH,
  } = params
  const { result, add } = createSignalTally()
  const createdAt = new Date(account.created_at).getTime()
  const ctx: AccountCheckContext = {
    account, opts, accountSignalConfig, activitySignalConfig, createdAt,
    accountAgeMs: Date.now() - createdAt,
    homoglyphMatchingEnabled: opts.homoglyphMatching?.enabled ?? true,
    add,
  }
  const text = buildProfileText(account, posts, ctx.homoglyphMatchingEnabled)
  const links = resolveLinkPatterns(opts)

  // Called in this order so signals and reasons keep their order.
  scoreProfileSetupSignals(ctx)
  scoreBioSignals(ctx, text.bio, instanceLanguage)

  if (accountSignalConfig.botSelfReport.enabled && account.account.bot) {
    const pts = accountSignalConfig.botSelfReport.score
    add('botSelfReport', pts, `Account self-identifies as a bot (+${pts})`)
  }

  const noHeader = account.approved && !hasProfileImage(account.account.header)
  const noHeaderOpts = opts.noHeader
  if ((noHeaderOpts?.enabled ?? true) && noHeader && ctx.accountAgeMs > 24 * 60 * 60 * 1000) {
    const pts = noHeaderOpts?.score ?? 5
    add('noHeader', pts, `No header/banner image after 24+ hours (+${pts})`)
  }

  scoreDisplayNameSignals(ctx, text)
  scoreFieldLinkSignals(ctx, text.fieldsText, links)
  scoreFollowSignals(ctx, firstFollowing)
  scoreDisplayNameIdentitySignals(ctx, text, seenDisplayNames)
  scoreCommercialContentSignals(ctx, text, links)
  scoreDecorativeScriptSignal(ctx, text)
  scoreKeywordSignals(ctx, text)
  scoreMissingContentSignals(ctx, text.displayName)
  scoreActivityTimingSignals(ctx, timezone, posts)
  scoreInviteRequestSignals(account, activitySignalConfig, inviteBatch, add)
  scoreConfirmationSignals(ctx)
  scorePostSignals({
    posts, postSignalConfig,
    following_count: account.account.following_count,
    username: text.username,
    paymentEnabled: links.paymentEnabled,
    paymentRe: links.paymentRe,
    homoglyphMatchingEnabled: ctx.homoglyphMatchingEnabled,
  }, add)

  return result
}

interface AccountCheckContext {
  account: AdminAccount
  opts: ScoringOptions
  accountSignalConfig: AccountSignalsConfig
  activitySignalConfig: ActivitySignalsConfig
  createdAt: number
  accountAgeMs: number
  homoglyphMatchingEnabled: boolean
  add: SignalTally['add']
}

type DualMatcher = ReturnType<typeof makeDualMatcher>

// Profile text in the shapes the checks match against, built once per account.
interface ProfileText {
  bio: string
  displayName: string
  displayNameMatcher: DualMatcher
  postsText: string
  username: string
  email: string
  inviteRequestText: string
  fieldsText: string
  profileTextRaw: string
  profileMatcher: DualMatcher
  contentMatcher: DualMatcher
  contentPlusFieldsTextRaw: string
  contentPlusFieldsMatcher: DualMatcher
}

function buildProfileText(account: AdminAccount, posts: MastodonStatus[], homoglyphMatchingEnabled: boolean): ProfileText {
  const bio = cleanHtml(account.account.note)
  const displayName = account.account.display_name ?? ''
  // Built unconditionally because both the display-name checks (URL) and the business-suffix
  // check need it; for an empty display name, every regex match returns null
  // so there's no risk of false positives — only a tiny amount of wasted work.
  const displayNameMatcher = makeDualMatcher(displayName, { homoglyphMatchingEnabled })
  // Flattened "name value" text of the structured profile fields (metadata rows),
  // reused by the fixed fields* signals and by custom keyword groups that
  // target the profile fields.
  const fieldsText = account.account.fields.map((f) => `${cleanHtml(f.name)} ${cleanHtml(f.value)}`).join(' ')
  const postsText = posts.map(p => cleanHtml(p.content)).join(' ')
  const username = account.username ?? ''
  const email = account.email ?? ''
  const inviteRequestText = account.invite_request ?? ''
  const profileTextRaw = `${bio} ${displayName} ${postsText}`
  const profileMatcher = makeDualMatcher(profileTextRaw, { homoglyphMatchingEnabled })
  // The fixed commercial/content signals (price, phone, business emoji, commercial
  // promo/keywords, invisible chars) also scan the signup reason. Custom keyword
  // groups instead opt in per-group via the `inviteRequest` target, so they keep
  // using profileMatcher as their base. Reuse profileMatcher when there's no reason.
  const contentTextRaw = inviteRequestText ? `${profileTextRaw} ${inviteRequestText}` : profileTextRaw
  const contentMatcher = inviteRequestText ? makeDualMatcher(contentTextRaw, { homoglyphMatchingEnabled }) : profileMatcher
  // Like contentMatcher, but also scans structured profile fields. Used
  // only where field content is a strong, not-already-covered tell
  // (invisible chars, prices, emoji, keyword lists) — payment/commercial
  // *domains* stay on contentMatcher to avoid double-coverage with fields*.
  const contentPlusFieldsTextRaw = fieldsText ? `${contentTextRaw} ${fieldsText}` : contentTextRaw
  const contentPlusFieldsMatcher = fieldsText ? makeDualMatcher(contentPlusFieldsTextRaw, { homoglyphMatchingEnabled }) : contentMatcher
  return {
    bio, displayName, displayNameMatcher, postsText, username, email, inviteRequestText, fieldsText,
    profileTextRaw, profileMatcher, contentMatcher, contentPlusFieldsTextRaw, contentPlusFieldsMatcher,
  }
}

interface LinkPatterns {
  paymentRe: RegExp | null
  commercialRe: RegExp | null
  paymentEnabled: boolean
  commercialEnabled: boolean
}

function resolveLinkPatterns(opts: ScoringOptions): LinkPatterns {
  const paymentOpts = opts.paymentDomains
  const paymentRe = opts.compiledRegexes
    ? opts.compiledRegexes.paymentRe
    : (paymentOpts?.domains ? buildDomainRegex([...paymentOpts.domains]) : PAYMENT_DOMAINS_RE)
  const commercialOpts = opts.commercialDomains
  const commercialRe = opts.compiledRegexes
    ? opts.compiledRegexes.commercialRe
    : (commercialOpts?.domains ? buildDomainRegex([...commercialOpts.domains]) : COMMERCIAL_DOMAINS_RE)

  const paymentEnabled = (paymentOpts?.enabled ?? true) && paymentRe !== null
  const commercialEnabled = (commercialOpts?.enabled ?? true) && commercialRe !== null
  return { paymentRe, commercialRe, paymentEnabled, commercialEnabled }
}

// Avatar and profile links, including ones set suspiciously fast after signup.
function scoreProfileSetupSignals(ctx: AccountCheckContext): void {
  const { account, opts, accountSignalConfig, accountAgeMs, add } = ctx
  const noAvatar = account.approved && !hasProfileImage(account.account.avatar)
  const noAvatarOpts = opts.noAvatar
  if ((noAvatarOpts?.enabled ?? true) && noAvatar && accountAgeMs > 24 * 60 * 60 * 1000) {
    const pts = noAvatarOpts?.score ?? 10
    add('noAvatar', pts, `No profile picture after 24+ hours (+${pts})`)
  } else if ((noAvatarOpts?.enabled ?? true) && noAvatar && accountAgeMs > 20 * 60 * 1000) {
    const pts = Math.round((noAvatarOpts?.score ?? 10) / 2)
    add('noAvatar', pts, `No profile picture after 20+ min (+${pts})`)
  }

  // Bots come pre-configured
  if (accountSignalConfig.earlyAvatar.enabled && hasProfileImage(account.account.avatar) && accountAgeMs < 60_000) {
    const pts = accountSignalConfig.earlyAvatar.score
    add('earlyAvatar', pts, `Avatar set within 1 min of account creation (+${pts})`)
  }

  if (accountSignalConfig.earlyLinks.enabled && account.account.fields.length >= 2) {
    const s = accountSignalConfig.earlyLinks.score
    const n = account.account.fields.length
    if (accountAgeMs < 60_000) {
      const pts = s * n
      add('earlyLinks', pts, `${n} profile links added within 1 min of account creation (+${pts})`, String(n))
    } else if (accountAgeMs < 4 * 60_000) {
      const pts = Math.round(s * 0.42 * n)
      add('earlyLinks', pts, `${n} profile links added within 4 mins of account creation (+${pts})`, String(n))
    }
  }
}

function scoreBioSignals(ctx: AccountCheckContext, bio: string, instanceLanguage: string | null): void {
  const { account, opts, accountSignalConfig, accountAgeMs, add } = ctx
  if (bio.length === 0) {
    const emptyBioOpts = opts.emptyBio
    if ((emptyBioOpts?.enabled ?? true) && account.approved && accountAgeMs > 20 * 60 * 1000) {
      const pts = emptyBioOpts?.score ?? 8
      add('emptyBio', pts, `Empty bio after 20+ min (+${pts})`)
    }
  } else {
    if (accountSignalConfig.earlyBio.enabled && accountAgeMs < 60_000) {
      const pts = accountSignalConfig.earlyBio.score
      add('earlyBio', pts, `Bio added within 1 min of account creation (+${pts})`)
    }
    const bioLetters = bio.replace(/[^a-z]/gi, '')
    if (bioLetters.length >= 8) {
      const bioVowels = (bioLetters.match(/[aeiou]/gi) ?? []).length
      if (accountSignalConfig.bioRandomChars.enabled && bioVowels / bioLetters.length < 0.1) {
        const pts = accountSignalConfig.bioRandomChars.score
        add('bioRandomChars', pts, `Bio looks like random characters (very few vowels) (+${pts})`)
      } else if (accountSignalConfig.bioConsonantRun.enabled && /[bcdfghjklmnpqrstvwxyz]{6,}/i.test(bio)) {
        const pts = accountSignalConfig.bioConsonantRun.score
        add('bioConsonantRun', pts, `Bio contains long consonant run (looks randomly generated) (+${pts})`)
      }
    }
  }

  // Language mismatch over bio + signup reason, not gated on bio being
  // present — a wrong-language reason is a tell even with an empty bio.
  // franc needs ≥100 chars of combined text to be reliable.
  if ((opts.languageCheck?.enabled ?? true) && accountSignalConfig.languageMismatch.enabled && instanceLanguage) {
    const langText = account.invite_request ? `${bio} ${account.invite_request}`.trim() : bio
    if (langText.length >= 100) {
      const detected639_3 = franc(langText, { minLength: 10 })
      const detected = ISO6393_TO_6391[detected639_3] ?? null
      const pts = opts.languageCheck?.score ?? accountSignalConfig.languageMismatch.score
      if (detected && detected !== instanceLanguage) {
        add('languageMismatch', pts, `Bio/reason language (${detected}) doesn't match instance language (${instanceLanguage}) (+${pts})`, detected)
      }
    }
  }

  // Contact block: a bio that bundles 2+ of {website, email, phone} is the
  // classic self-promoting-business pattern (this is exactly how the kitu360-style
  // SEO spam profiles slip through — link + email + phone all in the free-text
  // note, where the field-scoped commercial checks never look).
  if (accountSignalConfig.bioContactInfo.enabled && bio.length > 0) {
    let contactTypes = 0
    if (BIO_URL_RE.test(bio)) contactTypes++
    if (BIO_EMAIL_RE.test(bio)) contactTypes++
    if (PHONE_RE.test(bio)) contactTypes++
    if (contactTypes >= 2) {
      const pts = accountSignalConfig.bioContactInfo.score
      add('bioContactInfo', pts, `Bio bundles ${contactTypes} contact methods (website/email/phone) (+${pts})`, String(contactTypes))
    }
  }
}

function scoreDisplayNameSignals(ctx: AccountCheckContext, { displayName, displayNameMatcher }: ProfileText): void {
  const { accountSignalConfig, add } = ctx
  if (displayName.length > 0) {
    if (accountSignalConfig.displayNameUrl.enabled) {
      const r = displayNameMatcher.test(/https?:\/\/\S+/)
      if (r.matched) {
        const pts = accountSignalConfig.displayNameUrl.score
        add('displayNameUrl', pts, `Display name contains a URL${marker(r.homoglyph)} (+${pts})`)
      }
    }
    if (accountSignalConfig.displayNameCaps.enabled) {
      // normalizeKeepCase folds fullwidth/Cyrillic-uppercase to ASCII Latin without
      // lowercasing, so all-caps detection still works against `ＡＡＡＡ` or `АААА`.
      const dnLetters = normalizeKeepCase(displayName).replace(/[^a-zA-Z]/g, '')
      if (dnLetters.length >= 4 && dnLetters === dnLetters.toUpperCase()) {
        const pts = accountSignalConfig.displayNameCaps.score
        add('displayNameCaps', pts, `Display name is all-caps (+${pts})`)
      }
    }
    const emojiMatches = displayName.match(/\p{Emoji_Presentation}|\p{Extended_Pictographic}/gu) ?? []
    if (accountSignalConfig.displayNameEmoji.enabled && emojiMatches.length > 4) {
      const pts = accountSignalConfig.displayNameEmoji.score
      add('displayNameEmoji', pts, `Display name has excessive emoji (${emojiMatches.length}) (+${pts})`, String(emojiMatches.length))
    }
  }
}

function scoreFieldLinkSignals(
  ctx: AccountCheckContext,
  fieldsText: string,
  { paymentRe, commercialRe, paymentEnabled, commercialEnabled }: LinkPatterns,
): void {
  const { account, opts, homoglyphMatchingEnabled, add } = ctx
  const paymentOpts = opts.paymentDomains
  const commercialOpts = opts.commercialDomains
  if (account.account.fields.length > 0 && (paymentEnabled || commercialEnabled)) {
    const fieldsMatcher = makeDualMatcher(fieldsText, { homoglyphMatchingEnabled })
    // Payment is checked first; commercial is the fallback for the same field text.
    let fired = false
    if (paymentEnabled) {
      const r = fieldsMatcher.test(paymentRe!)
      if (r.matched) {
        const pts = paymentOpts?.score ?? 20
        add('fieldsPaymentLink', pts, `Profile fields contain payment/fundraising platform link${marker(r.homoglyph)} (+${pts})`)
        fired = true
      }
    }
    if (!fired && commercialEnabled) {
      const r = fieldsMatcher.test(commercialRe!)
      if (r.matched) {
        const pts = commercialOpts?.score ?? 8
        add('fieldsCommercialLink', pts, `Profile fields contain commercial platform link${marker(r.homoglyph)} (+${pts})`)
      }
    }
  }
}

function scoreFollowSignals(ctx: AccountCheckContext, firstFollowing: { acct: string } | null): void {
  const { account, activitySignalConfig, accountAgeMs, add } = ctx
  const { following_count } = account.account
  if (activitySignalConfig.followingFast.enabled) {
    const s = activitySignalConfig.followingFast.score
    if (accountAgeMs < 60 * 60 * 1000 && following_count >= 40) {
      add('followingFast', s, `Following ${following_count} accounts within first hour of registration (+${s})`, String(following_count))
    } else if (accountAgeMs < 24 * 60 * 60 * 1000 && following_count > 300) {
      const pts = Math.round(s * 0.75)
      add('followingFast', pts, `Following ${following_count} accounts within first 24 hours (+${pts})`, String(following_count))
    }
  }

  if (activitySignalConfig.firstFollowBskyBridgy.enabled && firstFollowing?.acct === 'bsky.brid.gy@bsky.brid.gy') {
    const pts = activitySignalConfig.firstFollowBskyBridgy.score
    add('firstFollowBskyBridgy', pts, `First account followed is the Bluesky bridge bot (@bsky.brid.gy@bsky.brid.gy) (+${pts})`)
  }
}

// Business suffix in the display name, and the same name reused across the scan batch.
function scoreDisplayNameIdentitySignals(
  ctx: AccountCheckContext,
  { displayName, displayNameMatcher }: ProfileText,
  seenDisplayNames: Map<string, number>,
): void {
  const { accountSignalConfig, add } = ctx
  if (accountSignalConfig.displayNameBusiness.enabled) {
    const plain = displayNameMatcher.test(BUSINESS_PLAIN)
    const dotted = displayNameMatcher.test(BUSINESS_DOTTED)
    if (plain.matched || dotted.matched) {
      const pts = accountSignalConfig.displayNameBusiness.score
      const homoglyphOnly = !(
        (plain.matched && !plain.homoglyph) || (dotted.matched && !dotted.homoglyph)
      )
      add('displayNameBusiness', pts, `Display name contains business entity suffix (Ltd, LLC, GmbH, etc.)${marker(homoglyphOnly)} (+${pts})`)
    }
  }

  if (accountSignalConfig.sharedDisplayName.enabled && displayName.trim()) {
    const dnBucket = displayName.trim().toLowerCase()
    const count = seenDisplayNames.get(dnBucket) ?? 0
    // `count` includes this account; tiers count the others.
    const pts = matchTierScore(effectiveMatchTiers(accountSignalConfig.sharedDisplayName, 'sharedDisplayName'), count - 1)
    if (pts > 0) {
      const who = count === 2 ? 'another account' : `${count - 1} other accounts`
      add('sharedDisplayName', pts, `Display name shared with ${who} in this scan batch ("${displayName}") (+${pts})`)
    }
  }
}

// Commercial and evasion tells anywhere in the profile, posts or signup reason.
function scoreCommercialContentSignals(
  ctx: AccountCheckContext,
  { contentMatcher, contentPlusFieldsMatcher, contentPlusFieldsTextRaw }: ProfileText,
  { paymentRe, commercialRe, paymentEnabled, commercialEnabled }: LinkPatterns,
): void {
  const { accountSignalConfig, add } = ctx
  if (accountSignalConfig.profilePrice.enabled) {
    const r = contentPlusFieldsMatcher.test(/[$€£¥₹₩₺₽]\s*\d+|\d+\s*[$€£¥₹₩₺₽]/)
    if (r.matched) {
      const pts = accountSignalConfig.profilePrice.score
      add('profilePrice', pts, `Profile/post contains price/currency pattern${marker(r.homoglyph)} (+${pts})`)
    }
  }

  // Lookarounds reject embedded digit runs (e.g. "12-345-67890123") so we only
  // flag actual phone-shaped sequences. PHONE_RE also catches separator-less
  // runs (e.g. a 10-digit Vietnamese mobile), which the separated-only pattern
  // used to miss entirely.
  if (accountSignalConfig.profilePhone.enabled) {
    const r = contentMatcher.test(PHONE_RE)
    if (r.matched) {
      const pts = accountSignalConfig.profilePhone.score
      add('profilePhone', pts, `Profile/post contains phone number${marker(r.homoglyph)} (+${pts})`)
    }
  }

  // Emoji codepoints aren't touched by normalization, so no homoglyph marker needed.
  if (accountSignalConfig.profileBusinessEmoji.enabled) {
    const r = contentPlusFieldsMatcher.test(/[\u{1F4B0}\u{1F4B8}\u{1F6D2}\u{1F6CD}\u{1F4E6}\u{1F4C8}\u{1F4CA}\u{1F4BC}\u{1F3EA}\u{1F3EC}\u{1F3E2}]/u)
    if (r.matched) {
      const pts = accountSignalConfig.profileBusinessEmoji.score
      add('profileBusinessEmoji', pts, `Profile/post contains commercial/business emoji (+${pts})`)
    }
  }

  if (commercialEnabled && accountSignalConfig.commercialPromo.enabled) {
    const r = contentMatcher.test(commercialRe!)
    if (r.matched) {
      const pts = accountSignalConfig.commercialPromo.score
      add('commercialPromo', pts, `Profile/post contains cross-platform promotion link (Shopify, etc.)${marker(r.homoglyph)} (+${pts})`)
    }
  }

  // Payment/fundraising domains anywhere in the profile text (bio, display
  // name, posts). Off by default: creators legitimately link a
  // Patreon/Ko-fi, so this is opt-in for instances treating any payment
  // link as promotional.
  if (paymentEnabled && accountSignalConfig.profilePaymentLink.enabled) {
    const r = contentMatcher.test(paymentRe!)
    if (r.matched) {
      const pts = accountSignalConfig.profilePaymentLink.score
      add('profilePaymentLink', pts, `Profile/post contains payment/fundraising platform link${marker(r.homoglyph)} (+${pts})`)
    }
  }

  if (accountSignalConfig.invisibleChars.enabled) {
    // Scans profile text + reason + fields: zero-width/bidi chars are a strong evasion
    // tell wherever they appear, and neither the invite-request nor the fields* signals look for them.
    const invMatches = contentPlusFieldsTextRaw.match(INVISIBLE_CHARS_DETECT_RE)
    if (invMatches && invMatches.length > 0) {
      const pts = accountSignalConfig.invisibleChars.score
      const codepoints = [...new Set(invMatches.map((c) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`))].join(', ')
      const plural = invMatches.length > 1 ? 's' : ''
      add('invisibleChars', pts, `Profile/post contains ${invMatches.length} invisible/zero-width character${plural} (${codepoints}) (+${pts})`, codepoints)
    }
  }
}

function scoreDecorativeScriptSignal(ctx: AccountCheckContext, { displayName, bio, postsText }: ProfileText): void {
  const { account, opts, add } = ctx
  const decorativeOpts = opts.decorativeScript
  if (decorativeOpts?.enabled) {
    // Evaluate the display name and the bio+posts separately so a decorative
    // display name isn't diluted by a long plain-text bio (and vice versa), then
    // score once on whichever segment reaches the highest tier.
    const segments = [
      { where: 'Display name', stats: decorativeScriptStats(displayName) },
      { where: 'Bio/posts', stats: decorativeScriptStats(`${bio} ${postsText}`) },
      // Scored as its own segment (like display name) so a stylized reason isn't
      // diluted by plain bio/post text. Only approval-required instances collect a
      // reason; elsewhere it's null and the min-letter filter drops the segment.
      { where: 'Reason to join', stats: decorativeScriptStats(account.invite_request ?? '') },
    ].filter(({ stats }) => stats.total >= DECORATIVE_MIN_LETTERS)
    // Bands are sorted by threshold descending (see buildScoringOptions), so the
    // first match is the highest tier the segment's decorative % has crossed.
    const scored = segments
      .map(({ where, stats }) => {
        const pct = Math.round(stats.ratio * 100)
        return { where, stats, pct, hit: decorativeOpts.bands.find((b) => pct >= b.threshold) }
      })
      .filter((s): s is typeof s & { hit: { threshold: number; score: number } } => s.hit !== undefined)
    if (scored.length > 0) {
      const best = scored.reduce((a, b) => (b.hit.score > a.hit.score ? b : a))
      add('decorativeScript', best.hit.score,
        `${best.where} is ${best.pct}% decorative/stylized Unicode letters (e.g. ${best.stats.samples.join('')}) (+${best.hit.score})`,
        `${best.pct}%`)
    }
  }
}

// Commercial keyword lists and custom keyword groups.
function scoreKeywordSignals(ctx: AccountCheckContext, text: ProfileText): void {
  const { opts, homoglyphMatchingEnabled, add } = ctx
  const {
    bio, displayName, postsText, username, email, inviteRequestText, fieldsText,
    profileTextRaw, profileMatcher, contentPlusFieldsMatcher,
  } = text
  // Both branches (compiled / inline-fallback) report keyword matches the same way.
  // The only difference is wording: commercial-list matches read "<lang> commercial
  // keywords", custom-group matches read '"<label>" keywords'.
  const pushKwReason = (
    matcher: typeof profileMatcher,
    pattern: CompiledKeywordPattern,
    label: string,
    scorePerMatch: number,
    kind: 'commercial' | 'custom',
  ): void => {
    const r = pattern.kind === 'native' ? matcher.match(pattern.value) : matcher.matchRe2(pattern.value)
    if (!r.matches.length) return
    const pts = scorePerMatch * r.matches.length
    const uniqueArr = [...new Set(r.matches.map((m) => m.toLowerCase()))]
    // pattern.kind is only ever 're2' for a regex-mode custom group; commercial
    // lists always compile to a native RegExp, so this can't fire for those.
    const regexNote = pattern.kind === 're2' ? ' (with regex)' : ''
    const phrase = kind === 'commercial' ? `${label} commercial keywords` : `"${label}"${regexNote} keywords`
    add(kind === 'commercial' ? 'commercialKeyword' : 'customKeyword', pts,
      `Profile/post contains ${phrase} x${r.matches.length}: ${uniqueArr.join(', ')}${marker(r.homoglyph)} (${pts < 0 ? pts : `+${pts}`})`,
      label)
  }

  // Builds (and caches by targets combo) a matcher scoped to the fields a custom
  // keyword group targets. Shared by the compiled hot-scan path and the
  // inline-fallback/preview path so target resolution can't silently diverge
  // between the two.
  const targetMatcherCache = new Map<string, typeof profileMatcher>()
  const getTargetMatcher = (t: CustomKeywordGroupTargets): typeof profileMatcher => {
    // The default (bio+displayName+posts) is the common case and matches
    // profileMatcher exactly, so skip rebuilding it.
    if (t.bio && t.displayName && t.posts && !t.username && !t.email && !t.inviteRequest && !t.fields) return profileMatcher
    const key = `${t.bio}${t.displayName}${t.posts}${t.username ?? false}${t.email ?? false}${t.inviteRequest ?? false}${t.fields ?? false}`
    let matcher = targetMatcherCache.get(key)
    if (!matcher) {
      const parts: string[] = []
      if (t.bio) parts.push(bio)
      if (t.displayName) parts.push(displayName)
      if (t.posts) parts.push(postsText)
      if (t.username) parts.push(username)
      if (t.email) parts.push(email)
      if (t.inviteRequest) parts.push(inviteRequestText)
      if (t.fields) parts.push(fieldsText)
      const targetRaw = parts.length ? parts.join(' ') : profileTextRaw
      matcher = makeDualMatcher(targetRaw, { homoglyphMatchingEnabled })
      targetMatcherCache.set(key, matcher)
    }
    return matcher
  }

  if (opts.compiledRegexes) {
    for (const { label, score: listScore, pattern } of opts.compiledRegexes.kwPatterns) {
      pushKwReason(contentPlusFieldsMatcher, { kind: 'native', value: pattern }, label, listScore, 'commercial')
    }
    for (const { label, score: groupScore, pattern, targets: t } of opts.compiledRegexes.customGroupPatterns) {
      pushKwReason(getTargetMatcher(t), pattern, label, groupScore, 'custom')
    }
  } else {
    const kwLists = opts.commercialKeywordLists ??
      DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => ({ code: l.code, label: l.label, enabled: true, score: 12, custom: null }))
    const defaultKwMap = new Map(DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => [l.code, l]))
    for (const list of kwLists) {
      if (!list.enabled) continue
      const defaultDef = defaultKwMap.get(list.code)
      const words = list.custom ?? defaultDef?.words ?? []
      if (!words.length) continue
      const pattern = buildKeywordPattern(words, defaultDef?.wordBoundary ?? true)
      pushKwReason(contentPlusFieldsMatcher, { kind: 'native', value: pattern }, list.label, list.score, 'commercial')
    }
    for (const group of (opts.customKeywordGroups ?? [])) {
      if (!group.enabled || !group.words.length) continue
      const t = group.targets ?? { displayName: true, bio: true, posts: true }
      let pattern: CompiledKeywordPattern
      if (group.useRegex) {
        const re2 = compileRegexGroup(group.words)
        if (!re2) continue
        pattern = { kind: 're2', value: re2 }
      } else {
        pattern = { kind: 'native', value: buildKeywordPattern(group.words, group.wordBoundary ?? true) }
      }
      pushKwReason(getTargetMatcher(t), pattern, group.label, group.score, 'custom')
    }
  }
}

function scoreMissingContentSignals(ctx: AccountCheckContext, displayName: string): void {
  const { account, opts, accountSignalConfig, accountAgeMs, add } = ctx
  if (accountSignalConfig.noDisplayName.enabled && account.approved && !displayName.trim()) {
    const pts = accountSignalConfig.noDisplayName.score
    add('noDisplayName', pts, `No display name set (+${pts})`)
  }

  const noPostsOpts = opts.noPosts
  if (account.account.statuses_count === 0 && (noPostsOpts?.enabled ?? true) && accountAgeMs > 20 * 60 * 1000) {
    const pts = noPostsOpts?.score ?? 5
    add('noPosts', pts, `Zero posts after 20+ min (+${pts})`)
  }
}

// Signup hour, time to first post, and post rate.
function scoreActivityTimingSignals(ctx: AccountCheckContext, timezone: string | null, posts: MastodonStatus[]): void {
  const { account, opts, activitySignalConfig, createdAt, accountAgeMs, add } = ctx
  if (timezone) {
    try {
      const signupDate = new Date(account.created_at)
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hour12: false }).formatToParts(signupDate)
      const hour = parseInt(parts.find((p) => p.type === 'hour')?.value ?? '12', 10)
      const nightOpts = opts.nightSignup
      if ((nightOpts?.enabled ?? true) && hour >= 1 && hour <= 6) {
        const pts = nightOpts?.score ?? 35
        add('nightSignup', pts, `Account created in the middle of the night (${hour}:xx in ${timezone}) (+${pts})`, String(hour))
      }
    } catch {
      // Invalid timezone — skip
    }
  }

  const accountAgeHours = accountAgeMs / (1000 * 60 * 60)
  // Only treat the oldest fetched post as the "first post" when we know it actually is one.
  // The Mastodon API call caps at 20; if the account has more, posts[length-1] is the 20th-most-recent,
  // not the actual first post — would produce false negatives for active accounts.
  const haveOldestPost = posts.length > 0 && posts.length >= account.account.statuses_count
  const oldestPost = haveOldestPost ? posts[posts.length - 1] : null
  if (activitySignalConfig.earlyPost.enabled && oldestPost) {
    const s = activitySignalConfig.earlyPost.score
    const firstPostMs = new Date(oldestPost.created_at).getTime() - createdAt
    const firstPostMinutes = firstPostMs / (1000 * 60)
    if (firstPostMinutes < 2) {
      add('earlyPost', s, `Posted within ${Math.round(firstPostMinutes)} min of registration (scripted behaviour) (+${s})`)
    } else if (firstPostMinutes < 10) {
      const pts = Math.round(s * 0.48)
      add('earlyPost', pts, `Posted within ${Math.round(firstPostMinutes)} min of registration (+${pts})`)
    }
  }

  const { statuses_count } = account.account
  if (activitySignalConfig.postRate.enabled) {
    const s = activitySignalConfig.postRate.score
    if (accountAgeHours > 0) {
      const postsPerHour = statuses_count / accountAgeHours
      const rate = postsPerHour.toFixed(1)
      if (postsPerHour > 20) {
        const pts = Math.round(s * 0.71)
        add('postRate', pts, `Very high post rate: ${rate} posts/hr (+${pts})`, rate)
      } else if (postsPerHour > 10) {
        const pts = Math.round(s * 0.34)
        add('postRate', pts, `High post rate: ${rate} posts/hr (+${pts})`, rate)
      }
    } else if (statuses_count > 10) {
      add('postRate', s, `${statuses_count} posts within first hour of registration (+${s})`, String(statuses_count))
    }
  }
}

function scoreConfirmationSignals(ctx: AccountCheckContext): void {
  const { account, opts, activitySignalConfig, accountAgeMs, add } = ctx
  const accountAgeHours = accountAgeMs / (1000 * 60 * 60)
  // Real users rarely click a confirmation link that fast; bots often bypass it
  const ageSeconds = accountAgeMs / 1000
  if (activitySignalConfig.fastConfirmation.enabled && account.confirmed && ageSeconds < 60) {
    const s = activitySignalConfig.fastConfirmation.score
    const pts = ageSeconds < 5 ? s : ageSeconds < 15 ? Math.round(s * 0.48) : ageSeconds < 30 ? Math.round(s * 0.24) : Math.max(1, Math.round(s * 0.08))
    add('fastConfirmation', pts, `Email confirmed within ${Math.round(ageSeconds)}s of account creation (+${pts})`)
  }

  const unconfirmedEmailOpts = opts.unconfirmedEmail
  if (unconfirmedEmailOpts?.enabled && !account.confirmed) {
    // Bands are sorted by hours descending (see buildScoringOptions), so the
    // first match is the highest tier the account's age has crossed.
    const hit = unconfirmedEmailOpts.bands.find((b) => accountAgeHours >= b.hours)
    if (hit) {
      add('unconfirmedEmail', hit.score, `Email still unconfirmed after ${formatHoursPeriod(hit.hours)}+ (+${hit.score})`)
    }
  }
}

// Signup-reason signals, including the cross-account ones that need the whole scan batch.
function scoreInviteRequestSignals(
  account: AdminAccount,
  activitySignalConfig: ActivitySignalsConfig,
  inviteBatch: InviteRequestBatch,
  add: SignalTally['add'],
): void {
  if (!account.invite_request?.trim()) {
    // Only suspicious when the instance actually asked for a reason — on
    // open-registration instances every account legitimately has none.
    if (activitySignalConfig.inviteRequestEmpty.enabled && inviteBatch.registrationMode === 'approval') {
      const pts = activitySignalConfig.inviteRequestEmpty.score
      add('inviteRequestEmpty', pts, `No reason given on an approval-required signup (+${pts})`)
    }
  } else {
    // Open/closed-mode web signups have no reason field, so any reason came via the API.
    // Pending accounts signed up before a switch away from approval mode, so they're skipped.
    const mode = inviteBatch.registrationMode
    const noField = activitySignalConfig.inviteRequestNoField.enabled && (mode === 'open' || mode === 'closed') && account.approved
    if (noField) {
      const pts = activitySignalConfig.inviteRequestNoField.score
      add('inviteRequestNoField', pts, `Reason given on a signup with no reason field (registrations: ${mode}) (+${pts})`, mode)
    }
    // No nested quantifiers below, and Mastodon caps the reason at 420 characters.
    const req = normalizeForMatching(account.invite_request)  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
    // Edge case: NFKD can expand ligatures (ﬃ → ffi), so a 9-char request
    // containing them may normalize past the threshold and miss the "short"
    // signal. Tradeoff accepted; nobody types ligatures into invite requests.
    // Low-effort checks are skipped when noField fired: one bot reason shouldn't score twice.
    if (!noField) {
      if (activitySignalConfig.inviteRequestShort.enabled && req.length < 10) {
        const pts = activitySignalConfig.inviteRequestShort.score
        add('inviteRequestShort', pts, `Very short invite request text (+${pts})`)
      } else if (activitySignalConfig.inviteRequestTooShort.enabled && req.length < 25) {
        const pts = activitySignalConfig.inviteRequestTooShort.score
        add('inviteRequestTooShort', pts, `Short, low-effort invite request text (+${pts})`)
      }
    }
    if (!noField && activitySignalConfig.inviteRequestRepeats.enabled && /(.)\1{3,}/.test(req)) {
      const pts = activitySignalConfig.inviteRequestRepeats.score
      add('inviteRequestRepeats', pts, `Repeated characters in invite request (+${pts})`)
    }
    if (!noField && activitySignalConfig.inviteRequestEqualsUsername.enabled && req.trim() === normalizeForMatching(account.username)) {
      const pts = activitySignalConfig.inviteRequestEqualsUsername.score
      add('inviteRequestEqualsUsername', pts, `Invite request text matches the username (+${pts})`)
    }
    if (activitySignalConfig.inviteRequestPromoKeywords.enabled) {
      const kw = req.match(INVITE_PROMO_RE)
      const hasUrl = INVITE_URL_RE.test(req)
      if (kw || hasUrl) {
        const pts = activitySignalConfig.inviteRequestPromoKeywords.score
        const what = kw ? `promotional keyword ("${kw[0]}")` : 'a link'
        add('inviteRequestPromoKeywords', pts, `Invite request contains ${what} (+${pts})`, kw ? kw[0] : 'link')
      }
    }

    scoreInviteRequestBatchSignals(req, activitySignalConfig, inviteBatch, add)
  }
}

// Cross-account invite-request signals, which need the whole scan batch.
function scoreInviteRequestBatchSignals(
  req: string,
  activitySignalConfig: ActivitySignalsConfig,
  inviteBatch: InviteRequestBatch,
  add: SignalTally['add'],
): void {
  // Reuse the already-normalized `req` rather than normalizing a third
  // time. Short/generic reasons aren't aggregated into the batch, so
  // their lookups miss and nothing fires — the substance gate lives in
  // buildInviteRequestBatch.
  const keys = inviteRequestKeysFromNormalized(req)
  if (!keys) return
  const cluster = inviteBatch.exact.get(keys.exact)
  const exactCount = cluster?.count ?? 0
  // Counts include this account; tiers count the others.
  const exactPts = activitySignalConfig.inviteRequestDuplicate.enabled && exactCount >= 2
    ? matchTierScore(effectiveMatchTiers(activitySignalConfig.inviteRequestDuplicate, 'inviteRequestDuplicate'), exactCount - 1) : 0
  const nearCount = keys.skeleton ? inviteBatch.skeleton.get(keys.skeleton) ?? 0 : 0
  const nearPts = activitySignalConfig.inviteRequestNearDuplicate.enabled && nearCount >= 2
    ? matchTierScore(effectiveMatchTiers(activitySignalConfig.inviteRequestNearDuplicate, 'inviteRequestNearDuplicate'), nearCount - 1) : 0
  // Identical text shares a skeleton too, so only the higher of the two counts.
  if (exactPts > 0 && exactPts >= nearPts) {
    add('inviteRequestDuplicate', exactPts, exactCount >= 3
      ? `Identical invite request reused by ${exactCount} accounts in this scan batch (+${exactPts})`
      : `Identical invite request shared with another account in this scan batch (+${exactPts})`,
    String(exactCount))
  } else if (nearPts > 0) {
    // The near-duplicate tiers can outscore exact ones, so say when some matches are identical.
    const identical = exactCount >= 2 ? `, ${exactCount - 1} of them identical` : ''
    add('inviteRequestNearDuplicate', nearPts, nearCount >= 3
      ? `Near-identical invite request to ${nearCount - 1} other accounts in this scan batch${identical} (+${nearPts})`
      : `Near-identical invite request to another account in this scan batch${identical ? ' (identical)' : ''} (+${nearPts})`,
    String(nearCount))
  }
  if (activitySignalConfig.inviteRequestBurst.enabled && cluster && exactCount >= 3
      && cluster.maxTime - cluster.minTime <= INVITE_BURST_WINDOW_MS) {
    const pts = activitySignalConfig.inviteRequestBurst.score
    const mins = Math.round((cluster.maxTime - cluster.minTime) / 60000)
    add('inviteRequestBurst', pts, `Reused invite request from a signup burst (${exactCount} accounts within ${mins} min) (+${pts})`, String(exactCount))
  }
}

// Signals from the sampled recent posts (up to 20).
function scorePostSignals(
  { posts, postSignalConfig, following_count, username, paymentEnabled, paymentRe, homoglyphMatchingEnabled }: {
    posts: MastodonStatus[]
    postSignalConfig: PostSignalsConfig
    following_count: number
    username: string
    paymentEnabled: boolean
    paymentRe: RegExp | null
    homoglyphMatchingEnabled: boolean
  },
  add: SignalTally['add'],
): void {
  if (posts.length > 0) {
    try {
      const cleaned = posts.map((p) => cleanHtml(p.content))
      const texts = cleaned.map((c) => normalizeForMatching(c))
      const unique = new Set(texts)
      // On a small sample, the >50% ratio requires near-total duplication to fire — a
      // brand-new account with e.g. 2 identical posts out of 3 total would otherwise
      // slip through. Below a handful of posts, any exact repeat is already unusual.
      const smallSampleRepeat = texts.length <= 5 && unique.size < texts.length
      if (postSignalConfig.duplicatePosts.enabled && (unique.size < texts.length * 0.5 || smallSampleRepeat)) {
        const pts = postSignalConfig.duplicatePosts.score
        // If normalization collapsed more posts than simple lowercasing did, the
        // dedup signal was strengthened by catching homoglyph-rotated reposts.
        const uniqueSimple = new Set(cleaned.map((c) => c.toLowerCase()))
        const homoglyph = unique.size < uniqueSimple.size
        add('duplicatePosts', pts, `${texts.length - unique.size} duplicate posts out of ${texts.length} sampled${marker(homoglyph)} (+${pts})`)
      }

      const avgTags = posts.reduce((sum, p) => sum + p.tags.length, 0) / posts.length
      if (postSignalConfig.hashtagSpam.enabled) {
        const s = postSignalConfig.hashtagSpam.score
        const avg = avgTags.toFixed(1)
        if (avgTags > 10) {
          add('hashtagSpam', s, `Excessive hashtag use: avg ${avg} tags/post (+${s})`, avg)
        } else if (avgTags > 5) {
          const pts = Math.round(s * 0.48)
          add('hashtagSpam', pts, `High hashtag use: avg ${avg} tags/post (+${pts})`, avg)
        }
      }

      const avgMentions = posts.reduce((sum, p) => sum + p.mentions.length, 0) / posts.length
      if (postSignalConfig.mentionSpam.enabled) {
        const s = postSignalConfig.mentionSpam.score
        const avg = avgMentions.toFixed(1)
        if (avgMentions > 5) {
          add('mentionSpam', s, `Excessive mentions: avg ${avg} mentions/post (+${s})`, avg)
        } else if (avgMentions > 2) {
          const pts = Math.round(s * 0.48)
          add('mentionSpam', pts, `High mention rate: avg ${avg} mentions/post (+${pts})`, avg)
        }
      }

      if (postSignalConfig.paymentLink.enabled && paymentEnabled) {
        const r = makeDualMatcher(cleaned.join(' '), { homoglyphMatchingEnabled }).match(paymentRe!)
        if (r.matches.length) {
          const pts = postSignalConfig.paymentLink.score
          add('paymentLink', pts, `Post contains payment/fundraising platform link (${r.matches[0].trim()})${marker(r.homoglyph)} (+${pts})`)
        }
      }

      const urlOnlyCount = texts.filter((t) => /^https?:\/\/\S+$/.test(t)).length
      if (postSignalConfig.urlOnly.enabled && urlOnlyCount > posts.length * 0.7) {
        const pts = postSignalConfig.urlOnly.score
        add('urlOnly', pts, `${urlOnlyCount}/${posts.length} sampled posts contain only a URL (+${pts})`, `${urlOnlyCount}/${posts.length}`)
      }

      if (postSignalConfig.burstPosting.enabled && posts.length >= 5) {
        const s = postSignalConfig.burstPosting.score
        const timestamps = posts.map((p) => new Date(p.created_at).getTime())
        const windowMs = Math.max(...timestamps) - Math.min(...timestamps)
        const windowMinutes = windowMs / (1000 * 60)
        if (windowMinutes < 2) {
          add('burstPosting', s, `${posts.length} posts sent within ${windowMinutes.toFixed(1)} min (burst posting) (+${s})`)
        } else if (windowMinutes < 10) {
          const pts = Math.round(s * 0.48)
          add('burstPosting', pts, `${posts.length} posts sent within ${windowMinutes.toFixed(1)} min (+${pts})`)
        }
      }

      // Genuine users who reply almost always follow at least a few of
      // the people they talk to. Following nobody while jumping straight
      // into other accounts' threads is a classic cold-outreach/reply-spam
      // pattern. Require replies into 3+ distinct accounts so a single
      // back-and-forth conversation (even with someone not followed)
      // doesn't trip this.
      if (postSignalConfig.strangerReplies.enabled && following_count === 0) {
        const replyCount = posts.filter((p) => p.in_reply_to_id).length
        const replyTargets = new Set(
          posts.map((p) => p.in_reply_to_id ? p.in_reply_to_account_id : null).filter((id): id is string => !!id)
        )
        if (replyTargets.size >= 3) {
          const s = postSignalConfig.strangerReplies.score
          const replyRatio = replyCount / posts.length
          if (replyRatio === 1) {
            add('strangerReplies', s,
              `All ${replyCount} sampled posts are replies to ${replyTargets.size} different accounts despite following zero accounts (+${s})`,
              String(replyCount))
          } else if (replyRatio >= 0.5) {
            const pts = Math.round(s * 0.5)
            add('strangerReplies', pts,
              `${replyCount}/${posts.length} sampled posts are replies to ${replyTargets.size} different accounts despite following zero accounts (+${pts})`,
              String(replyCount))
          }
        }
      }

      // Bot scripts register one app per account and name it after the username.
      if (postSignalConfig.appNamedAfterUsername.enabled) {
        const userKey = appNameKey(username)
        const app = userKey && !KNOWN_CLIENT_APP_KEYS.has(userKey)
          ? posts.find((p) => p.application?.name && appNameKey(p.application.name) === userKey)?.application
          : undefined
        if (app) {
          const pts = postSignalConfig.appNamedAfterUsername.score
          add('appNamedAfterUsername', pts, `Posts from an app named after the username ("${app.name}") (+${pts})`, app.name)
        }
      }
    } catch {
      // Ignore — posts unavailable
    }
  }
}
