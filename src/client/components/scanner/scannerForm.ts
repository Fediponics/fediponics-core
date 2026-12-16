import { DEFAULT_COMMON_TLDS, DEFAULT_SUSPICIOUS_TLDS, DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_DOMAINS, DEFAULT_COMMERCIAL_KEYWORD_LISTS, DEFAULT_EMAIL_FRAUD_BANDS, DEFAULT_IP_FRAUD_BANDS, DEFAULT_UNCONFIRMED_EMAIL_BANDS, DEFAULT_DECORATIVE_BANDS, DEFAULT_DOMAIN_AGE_BANDS, DEFAULT_IP_COUNT_BANDS, DEFAULT_COUNTRY_COUNT_BANDS, DEFAULT_COMMON_PROVIDERS, DEFAULT_VPS_HOST_KEYWORDS, DEFAULT_ACTION_MESSAGES, COUNTRY_SCORE_MIN, COUNTRY_SCORE_MAX } from '../../../shared/scanner-defaults.ts'
import type { CommercialKeywordListConfig, CustomKeywordGroupConfig, CountryEntry, UnconfirmedEmailBand, DecorativeBand, DomainAgeBand, IpCountBand, MxProviderEntry } from '../../../shared/scanner-defaults.ts'
import { DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS } from '../../../shared/scanner-signal-configs.ts'
import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import type { ScannerConfig, IpqsEmailState, IpqsIpState } from './types.ts'

// The scanner settings as the page edits them: list overrides as text, and
// action messages with the default filled in. formFromConfig loads one,
// payloadFromForm turns one into what POST /config saves.
export interface ScannerForm {
  intervalEnabled: boolean
  intervalMin: number
  silenceThreshold: number
  silenceEnabled: boolean
  freezeThreshold: number
  freezeEnabled: boolean
  suspendThreshold: number
  suspendEnabled: boolean
  rejectThreshold: number
  rejectEnabled: boolean
  approveThreshold: number
  approveEnabled: boolean
  maxAccountAgeDays: number
  timezone: string
  suspiciousTldsEnabled: boolean
  suspiciousTldsScore: number
  useCustomTlds: boolean
  tldListText: string
  useCustomCommonProviders: boolean
  commonProviderListText: string
  customDisposableListText: string
  useCustomVpsHostKeywords: boolean
  vpsHostKeywordListText: string
  // No built-in default (opt-in); empty text means "no ASNs blocked".
  asnBlocklistText: string
  commonTldsEnabled: boolean
  commonTldsScore: number
  subdomainEnabled: boolean
  subdomainScore: number
  nightSignupEnabled: boolean
  nightSignupScore: number
  languageCheckEnabled: boolean
  languageCheckScore: number
  homoglyphMatchingEnabled: boolean
  noAvatarEnabled: boolean
  noAvatarScore: number
  emptyBioEnabled: boolean
  emptyBioScore: number
  noHeaderEnabled: boolean
  noHeaderScore: number
  noPostsEnabled: boolean
  noPostsScore: number
  inviteChainEnabled: boolean
  inviteChainScore: number
  unconfirmedEmailEnabled: boolean
  unconfirmedEmailBands: UnconfirmedEmailBand[]
  decorativeScriptEnabled: boolean
  decorativeScriptBands: DecorativeBand[]
  domainAgeEnabled: boolean
  domainAgeBands: DomainAgeBand[]
  multipleIpsEnabled: boolean
  multipleIpsBands: IpCountBand[]
  multipleCountriesEnabled: boolean
  multipleCountriesBands: IpCountBand[]
  mxCustomProvidersEnabled: boolean
  mxCustomProviderEntries: MxProviderEntry[]
  paymentDomainsEnabled: boolean
  paymentDomainsScore: number
  useCustomPaymentDomains: boolean
  paymentDomainListText: string
  commercialDomainsEnabled: boolean
  commercialDomainsScore: number
  useCustomCommercialDomains: boolean
  commercialDomainListText: string
  useCustomCommonTlds: boolean
  commonTldListText: string
  keywordLists: CommercialKeywordListConfig[]
  customKeywordGroups: CustomKeywordGroupConfig[]
  ipqsEmail: IpqsEmailState
  ipqsIp: IpqsIpState
  usernameSignals: UsernameSignalsConfig
  emailSignals: EmailSignalsConfig
  accountSignals: AccountSignalsConfig
  activitySignals: ActivitySignalsConfig
  postSignals: PostSignalsConfig
  ipSignals: IpSignalsConfig
  ipVendor: 'ipqs' | 'abuseipdb'
  ipqsEnabled: boolean
  abuseipdbEnabled: boolean
  sfsRegion: 'global' | 'eu'
  silenceActionMessage: string
  freezeActionMessage: string
  suspendActionMessage: string
}

const defaultKeywordLists = (): CommercialKeywordListConfig[] =>
  DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => ({ code: l.code, label: l.label, enabled: true, score: 12, custom: null }))

// Before the first config arrives. Matches the server's defaults.
export function defaultScannerForm(): ScannerForm {
  return {
    intervalEnabled: true,
    intervalMin: 5,
    silenceThreshold: 70,
    silenceEnabled: true,
    freezeThreshold: 80,
    freezeEnabled: true,
    suspendThreshold: 90,
    suspendEnabled: false,
    rejectThreshold: 90,
    rejectEnabled: false,
    approveThreshold: 10,
    approveEnabled: false,
    maxAccountAgeDays: 7,
    timezone: '',
    suspiciousTldsEnabled: true,
    suspiciousTldsScore: 30,
    useCustomTlds: false,
    tldListText: DEFAULT_SUSPICIOUS_TLDS.join(' '),
    useCustomCommonProviders: false,
    commonProviderListText: DEFAULT_COMMON_PROVIDERS.join(' '),
    customDisposableListText: '',
    useCustomVpsHostKeywords: false,
    vpsHostKeywordListText: DEFAULT_VPS_HOST_KEYWORDS.join(', '),
    asnBlocklistText: '',
    commonTldsEnabled: true,
    commonTldsScore: 30,
    subdomainEnabled: true,
    subdomainScore: 25,
    nightSignupEnabled: true,
    nightSignupScore: 35,
    languageCheckEnabled: true,
    languageCheckScore: 30,
    homoglyphMatchingEnabled: true,
    noAvatarEnabled: false,
    noAvatarScore: 10,
    emptyBioEnabled: false,
    emptyBioScore: 8,
    noHeaderEnabled: false,
    noHeaderScore: 5,
    noPostsEnabled: false,
    noPostsScore: 5,
    inviteChainEnabled: true,
    inviteChainScore: 20,
    unconfirmedEmailEnabled: false,
    unconfirmedEmailBands: DEFAULT_UNCONFIRMED_EMAIL_BANDS,
    decorativeScriptEnabled: true,
    decorativeScriptBands: DEFAULT_DECORATIVE_BANDS,
    domainAgeEnabled: false,
    domainAgeBands: DEFAULT_DOMAIN_AGE_BANDS,
    multipleIpsEnabled: false,
    multipleIpsBands: DEFAULT_IP_COUNT_BANDS,
    multipleCountriesEnabled: false,
    multipleCountriesBands: DEFAULT_COUNTRY_COUNT_BANDS,
    mxCustomProvidersEnabled: false,
    mxCustomProviderEntries: [],
    paymentDomainsEnabled: true,
    paymentDomainsScore: 20,
    useCustomPaymentDomains: false,
    paymentDomainListText: DEFAULT_PAYMENT_DOMAINS.join(' '),
    commercialDomainsEnabled: true,
    commercialDomainsScore: 8,
    useCustomCommercialDomains: false,
    commercialDomainListText: DEFAULT_COMMERCIAL_DOMAINS.join(' '),
    useCustomCommonTlds: false,
    commonTldListText: DEFAULT_COMMON_TLDS.join(' '),
    keywordLists: defaultKeywordLists(),
    customKeywordGroups: [],
    ipqsEmail: {
      honeypotEnabled: false, honeypotScore: 50,
      spamTrapEnabled: false, spamTrapScore: 40,
      disposableEnabled: false, disposableScore: 35,
      fraudEnabled: true, fraudBands: DEFAULT_EMAIL_FRAUD_BANDS,
      recentAbuseEnabled: false, recentAbuseScore: 20,
      leakedEnabled: false, leakedScore: 2,
    },
    ipqsIp: {
      botEnabled: false, botScore: 35,
      fraudEnabled: true, fraudBands: DEFAULT_IP_FRAUD_BANDS,
      proxyEnabled: false, proxyScore: 15,
      vpnEnabled: false, vpnScore: 10,
      recentAbuseEnabled: false, recentAbuseScore: 15,
      countryEnabled: false, countryEntries: [], countryDefaultScore: null,
    },
    usernameSignals: DEFAULT_USERNAME_SIGNALS,
    emailSignals: DEFAULT_EMAIL_SIGNALS,
    accountSignals: DEFAULT_ACCOUNT_SIGNALS,
    activitySignals: DEFAULT_ACTIVITY_SIGNALS,
    postSignals: DEFAULT_POST_SIGNALS,
    ipSignals: DEFAULT_IP_SIGNALS,
    ipVendor: 'ipqs',
    ipqsEnabled: true,
    abuseipdbEnabled: true,
    sfsRegion: 'global',
    silenceActionMessage: DEFAULT_ACTION_MESSAGES.silenced,
    freezeActionMessage: DEFAULT_ACTION_MESSAGES.frozen,
    suspendActionMessage: DEFAULT_ACTION_MESSAGES.suspended,
  }
}

// The separators here are how each textarea shows its list; CustomListOverride's
// "Reset to default" uses the same ones.
export function formFromConfig(data: ScannerConfig): ScannerForm {
  const misc = data.misc_signals
  const email = data.ipqs_email_signals
  const ip = data.ipqs_ip_signals
  return {
    intervalEnabled: data.interval_enabled,
    intervalMin: data.interval_minutes,
    silenceThreshold: data.silence_threshold,
    silenceEnabled: data.silence_enabled,
    freezeThreshold: data.freeze_threshold,
    freezeEnabled: data.freeze_enabled,
    suspendThreshold: data.suspend_threshold,
    suspendEnabled: data.suspend_enabled,
    rejectThreshold: data.reject_threshold,
    rejectEnabled: data.reject_enabled,
    approveThreshold: data.approve_threshold,
    approveEnabled: data.approve_enabled,
    maxAccountAgeDays: data.max_account_age_days,
    timezone: data.timezone ?? '',
    suspiciousTldsEnabled: misc.suspiciousTlds.enabled,
    suspiciousTldsScore: misc.suspiciousTlds.score,
    useCustomTlds: data.suspicious_tlds_custom !== null,
    tldListText: (data.suspicious_tlds_custom ?? DEFAULT_SUSPICIOUS_TLDS).join(' '),
    useCustomCommonProviders: data.not_common_provider_custom !== null,
    commonProviderListText: (data.not_common_provider_custom ?? DEFAULT_COMMON_PROVIDERS).join(' '),
    customDisposableListText: (data.disposable_custom ?? []).join(' '),
    useCustomVpsHostKeywords: data.known_vps_host_keywords_custom !== null,
    vpsHostKeywordListText: (data.known_vps_host_keywords_custom ?? DEFAULT_VPS_HOST_KEYWORDS).join(', '),
    asnBlocklistText: (data.asn_blocklist_custom ?? []).join(', '),
    commonTldsEnabled: misc.commonTlds.enabled,
    commonTldsScore: misc.commonTlds.score,
    subdomainEnabled: misc.subdomain.enabled,
    subdomainScore: misc.subdomain.score,
    nightSignupEnabled: misc.nightSignup.enabled,
    nightSignupScore: misc.nightSignup.score,
    languageCheckEnabled: misc.languageCheck.enabled,
    languageCheckScore: misc.languageCheck.score,
    homoglyphMatchingEnabled: misc.homoglyphMatching.enabled,
    noAvatarEnabled: misc.noAvatar.enabled,
    noAvatarScore: misc.noAvatar.score,
    emptyBioEnabled: misc.emptyBio.enabled,
    emptyBioScore: misc.emptyBio.score,
    noHeaderEnabled: misc.noHeader.enabled,
    noHeaderScore: misc.noHeader.score,
    noPostsEnabled: misc.noPosts.enabled,
    noPostsScore: misc.noPosts.score,
    inviteChainEnabled: misc.inviteChain.enabled,
    inviteChainScore: misc.inviteChain.score,
    unconfirmedEmailEnabled: misc.unconfirmedEmail.enabled,
    unconfirmedEmailBands: misc.unconfirmedEmail.bands,
    decorativeScriptEnabled: misc.decorativeScript.enabled,
    decorativeScriptBands: misc.decorativeScript.bands,
    domainAgeEnabled: misc.domainAge.enabled,
    domainAgeBands: misc.domainAge.bands,
    multipleIpsEnabled: misc.multipleIps.enabled,
    multipleIpsBands: misc.multipleIps.bands,
    multipleCountriesEnabled: misc.multipleCountries.enabled,
    multipleCountriesBands: misc.multipleCountries.bands,
    mxCustomProvidersEnabled: misc.mxCustomProviders.enabled,
    mxCustomProviderEntries: misc.mxCustomProviders.entries ?? [],
    paymentDomainsEnabled: misc.paymentDomains.enabled,
    paymentDomainsScore: misc.paymentDomains.score,
    useCustomPaymentDomains: data.payment_domains_custom !== null,
    paymentDomainListText: (data.payment_domains_custom ?? DEFAULT_PAYMENT_DOMAINS).join(' '),
    commercialDomainsEnabled: misc.commercialDomains.enabled,
    commercialDomainsScore: misc.commercialDomains.score,
    useCustomCommercialDomains: data.commercial_domains_custom !== null,
    commercialDomainListText: (data.commercial_domains_custom ?? DEFAULT_COMMERCIAL_DOMAINS).join(' '),
    useCustomCommonTlds: data.common_tlds_custom !== null,
    commonTldListText: (data.common_tlds_custom ?? DEFAULT_COMMON_TLDS).join(' '),
    keywordLists: data.commercial_keyword_lists ?? defaultKeywordLists(),
    customKeywordGroups: data.custom_keyword_groups ?? [],
    ipqsEmail: {
      honeypotEnabled: email.honeypot.enabled, honeypotScore: email.honeypot.score,
      spamTrapEnabled: email.spamTrap.enabled, spamTrapScore: email.spamTrap.score,
      disposableEnabled: email.disposable.enabled, disposableScore: email.disposable.score,
      fraudEnabled: email.fraudScore.enabled, fraudBands: email.fraudScore.bands,
      recentAbuseEnabled: email.recentAbuse.enabled, recentAbuseScore: email.recentAbuse.score,
      leakedEnabled: email.leaked.enabled, leakedScore: email.leaked.score,
    },
    ipqsIp: {
      botEnabled: ip.bot.enabled, botScore: ip.bot.score,
      fraudEnabled: ip.fraudScore.enabled, fraudBands: ip.fraudScore.bands,
      proxyEnabled: ip.proxy.enabled, proxyScore: ip.proxy.score,
      vpnEnabled: ip.vpn.enabled, vpnScore: ip.vpn.score,
      recentAbuseEnabled: ip.recentAbuse.enabled, recentAbuseScore: ip.recentAbuse.score,
      countryEnabled: ip.country.enabled, countryEntries: ip.country.entries ?? [],
      countryDefaultScore: ip.country.defaultScore ?? null,
    },
    usernameSignals: data.username_signals,
    emailSignals: data.email_signals,
    accountSignals: data.account_signals,
    activitySignals: data.activity_signals,
    postSignals: data.post_signals,
    ipSignals: data.ip_signals,
    ipVendor: data.ip_reputation_vendor,
    ipqsEnabled: data.ipqs_enabled,
    abuseipdbEnabled: data.abuseipdb_enabled,
    sfsRegion: data.sfs_region,
    silenceActionMessage: data.silence_action_message ?? DEFAULT_ACTION_MESSAGES.silenced,
    freezeActionMessage: data.freeze_action_message ?? DEFAULT_ACTION_MESSAGES.frozen,
    suspendActionMessage: data.suspend_action_message ?? DEFAULT_ACTION_MESSAGES.suspended,
  }
}

const normalizeCountryEntries = (entries: CountryEntry[]) =>
  [...new Map(
    entries
      .filter(e => /^[A-Z]{2}$/.test(e.code) && e.score >= COUNTRY_SCORE_MIN && e.score <= COUNTRY_SCORE_MAX)
      .map(e => [e.code, e]),
  ).values()]

const normalizeMxProviderEntries = (entries: MxProviderEntry[]) =>
  [...new Map(
    entries
      .filter(e => e.host.trim().length > 0 && e.score >= 1 && e.score <= 100)
      .map(e => [e.host.toLowerCase().trim(), { ...e, host: e.host.toLowerCase().trim() }]),
  ).values()]

// A message left at its default (or blank) saves as null, so later default changes reach it.
const normalizeMessage = (val: string, def: string): string | null => {
  const t = val.trim()
  return t === '' || t === def ? null : t
}

const lowerList = (text: string) => text.split(/[\s,]+/).map((t) => t.toLowerCase().trim()).filter(Boolean)
const orNull = <T>(list: T[]) => list.length > 0 ? list : null

export function payloadFromForm(f: ScannerForm) {
  return {
    interval_enabled: f.intervalEnabled,
    interval_minutes: f.intervalMin,
    silence_threshold: f.silenceThreshold, silence_enabled: f.silenceEnabled,
    freeze_threshold: f.freezeThreshold, freeze_enabled: f.freezeEnabled,
    suspend_threshold: f.suspendThreshold, suspend_enabled: f.suspendEnabled,
    reject_threshold: f.rejectThreshold, reject_enabled: f.rejectEnabled,
    approve_threshold: f.approveThreshold, approve_enabled: f.approveEnabled,
    max_account_age_days: f.maxAccountAgeDays,
    timezone: f.timezone || null,
    suspicious_tlds_custom: f.useCustomTlds ? lowerList(f.tldListText) : null,
    not_common_provider_custom: f.useCustomCommonProviders ? lowerList(f.commonProviderListText) : null,
    disposable_custom: orNull(lowerList(f.customDisposableListText)),
    // Commas and newlines only: ISP names have spaces in them.
    known_vps_host_keywords_custom: f.useCustomVpsHostKeywords
      ? f.vpsHostKeywordListText.split(/[,\n]+/).map((k) => k.trim()).filter(Boolean)
      : null,
    asn_blocklist_custom: orNull(f.asnBlocklistText.split(/[,\n]+/).map((a) => a.trim().replace(/^as/i, '').trim()).filter(Boolean)),
    common_tlds_custom: f.useCustomCommonTlds ? lowerList(f.commonTldListText) : null,
    payment_domains_custom: f.useCustomPaymentDomains ? lowerList(f.paymentDomainListText) : null,
    commercial_domains_custom: f.useCustomCommercialDomains ? lowerList(f.commercialDomainListText) : null,
    commercial_keyword_lists: f.keywordLists,
    custom_keyword_groups: f.customKeywordGroups,
    misc_signals: {
      suspiciousTlds: { enabled: f.suspiciousTldsEnabled, score: f.suspiciousTldsScore },
      commonTlds: { enabled: f.commonTldsEnabled, score: f.commonTldsScore },
      subdomain: { enabled: f.subdomainEnabled, score: f.subdomainScore },
      nightSignup: { enabled: f.nightSignupEnabled, score: f.nightSignupScore },
      languageCheck: { enabled: f.languageCheckEnabled, score: f.languageCheckScore },
      homoglyphMatching: { enabled: f.homoglyphMatchingEnabled },
      noAvatar: { enabled: f.noAvatarEnabled, score: f.noAvatarScore },
      emptyBio: { enabled: f.emptyBioEnabled, score: f.emptyBioScore },
      noHeader: { enabled: f.noHeaderEnabled, score: f.noHeaderScore },
      noPosts: { enabled: f.noPostsEnabled, score: f.noPostsScore },
      paymentDomains: { enabled: f.paymentDomainsEnabled, score: f.paymentDomainsScore },
      commercialDomains: { enabled: f.commercialDomainsEnabled, score: f.commercialDomainsScore },
      inviteChain: { enabled: f.inviteChainEnabled, score: f.inviteChainScore },
      unconfirmedEmail: { enabled: f.unconfirmedEmailEnabled, bands: f.unconfirmedEmailBands },
      decorativeScript: { enabled: f.decorativeScriptEnabled, bands: f.decorativeScriptBands },
      domainAge: { enabled: f.domainAgeEnabled, bands: f.domainAgeBands },
      multipleIps: { enabled: f.multipleIpsEnabled, bands: f.multipleIpsBands },
      multipleCountries: { enabled: f.multipleCountriesEnabled, bands: f.multipleCountriesBands },
      mxCustomProviders: { enabled: f.mxCustomProvidersEnabled, entries: normalizeMxProviderEntries(f.mxCustomProviderEntries) },
    },
    ipqs_email_signals: {
      honeypot: { enabled: f.ipqsEmail.honeypotEnabled, score: f.ipqsEmail.honeypotScore },
      spamTrap: { enabled: f.ipqsEmail.spamTrapEnabled, score: f.ipqsEmail.spamTrapScore },
      disposable: { enabled: f.ipqsEmail.disposableEnabled, score: f.ipqsEmail.disposableScore },
      fraudScore: { enabled: f.ipqsEmail.fraudEnabled, bands: f.ipqsEmail.fraudBands },
      recentAbuse: { enabled: f.ipqsEmail.recentAbuseEnabled, score: f.ipqsEmail.recentAbuseScore },
      leaked: { enabled: f.ipqsEmail.leakedEnabled, score: f.ipqsEmail.leakedScore },
    },
    ipqs_ip_signals: {
      bot: { enabled: f.ipqsIp.botEnabled, score: f.ipqsIp.botScore },
      fraudScore: { enabled: f.ipqsIp.fraudEnabled, bands: f.ipqsIp.fraudBands },
      proxy: { enabled: f.ipqsIp.proxyEnabled, score: f.ipqsIp.proxyScore },
      vpn: { enabled: f.ipqsIp.vpnEnabled, score: f.ipqsIp.vpnScore },
      recentAbuse: { enabled: f.ipqsIp.recentAbuseEnabled, score: f.ipqsIp.recentAbuseScore },
      country: { enabled: f.ipqsIp.countryEnabled, entries: normalizeCountryEntries(f.ipqsIp.countryEntries), defaultScore: f.ipqsIp.countryDefaultScore },
    },
    username_signals: f.usernameSignals,
    email_signals: f.emailSignals,
    account_signals: f.accountSignals,
    activity_signals: f.activitySignals,
    post_signals: f.postSignals,
    ip_signals: f.ipSignals,
    ip_reputation_vendor: f.ipVendor,
    ipqs_enabled: f.ipqsEnabled,
    abuseipdb_enabled: f.abuseipdbEnabled,
    sfs_region: f.sfsRegion,
    silence_action_message: normalizeMessage(f.silenceActionMessage, DEFAULT_ACTION_MESSAGES.silenced),
    freeze_action_message: normalizeMessage(f.freezeActionMessage, DEFAULT_ACTION_MESSAGES.frozen),
    suspend_action_message: normalizeMessage(f.suspendActionMessage, DEFAULT_ACTION_MESSAGES.suspended),
  }
}

export type ScannerPayload = ReturnType<typeof payloadFromForm>

// Structural equality for JSON-shaped values; key order doesn't matter.
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const bs = b as unknown[]
    return a.length === bs.length && a.every((v, i) => sameValue(v, bs[i]))
  }
  const ak = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined)
  const bk = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined)
  return ak.length === bk.length && ak.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

// Unsaved changes, for the Save button: whether saving the form would store
// anything different from the config it was loaded from.
export function isFormDirty(form: ScannerForm, config: ScannerConfig | null): boolean {
  return config !== null && !sameValue(payloadFromForm(form), payloadFromForm(formFromConfig(config)))
}

// Each custom-list toggle rebases with its text: the text only saves while the toggle is on.
const LINKED_FIELDS: (keyof ScannerForm)[][] = [
  ['useCustomTlds', 'tldListText'],
  ['useCustomCommonProviders', 'commonProviderListText'],
  ['useCustomVpsHostKeywords', 'vpsHostKeywordListText'],
  ['useCustomPaymentDomains', 'paymentDomainListText'],
  ['useCustomCommercialDomains', 'commercialDomainListText'],
  ['useCustomCommonTlds', 'commonTldListText'],
]
const FIELD_GROUPS: (keyof ScannerForm)[][] = [
  ...LINKED_FIELDS,
  ...(Object.keys(defaultScannerForm()) as (keyof ScannerForm)[])
    .filter((k) => !LINKED_FIELDS.some((g) => g.includes(k))).map((k) => [k]),
]

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const entryId = (v: unknown): unknown => isPlainObject(v) ? v.id ?? v.code : undefined

// One value rebased: objects per key, and id/code-keyed lists per entry while
// the person hasn't added, removed or reordered entries. Anything else edited is kept whole.
function rebaseValue(form: unknown, base: unknown, next: unknown): unknown {
  if (sameValue(form, base)) return next
  if (isPlainObject(form) && isPlainObject(base) && isPlainObject(next)) {
    const out: Record<string, unknown> = {}
    for (const k of new Set([...Object.keys(form), ...Object.keys(next)])) {
      const v = rebaseValue(form[k], base[k], next[k])
      if (v !== undefined) out[k] = v
    }
    return out
  }
  if (Array.isArray(form) && Array.isArray(base) && Array.isArray(next)) {
    const ids = form.map(entryId)
    if (ids.every((id) => id !== undefined) && sameValue(ids, base.map(entryId))) {
      return next.map((n) => {
        const id = entryId(n)
        const i = ids.findIndex((x) => x === id)
        return i === -1 ? n : rebaseValue(form[i], base[i], n)
      })
    }
  }
  return form
}

// The form after the saved config moves from `base` to `next`: fields the
// person hasn't edited (still equal to base) take next's value, edited ones
// keep theirs. Exact, not normalized, so a trailing space or a half-filled row
// stays as an edit in progress, unless it would save nothing and next
// changed that field. An untouched form becomes `next`.
export function rebaseForm(form: ScannerForm, base: ScannerForm, next: ScannerForm): ScannerForm {
  const out = { ...form } as Record<keyof ScannerForm, unknown>
  let formPayload: ScannerPayload | undefined
  const take = (keys: (keyof ScannerForm)[]) => { for (const k of keys) out[k] = next[k] }
  for (const keys of FIELD_GROUPS) {
    if (keys.every((k) => sameValue(form[k], base[k]))) { take(keys); continue }
    if (keys.some((k) => !sameValue(next[k], base[k]))) {
      formPayload ??= payloadFromForm(form)
      const unedited = { ...form, ...Object.fromEntries(keys.map((k) => [k, base[k]])) }
      if (sameValue(formPayload, payloadFromForm(unedited))) { take(keys); continue }
    }
    if (keys.length === 1) out[keys[0]] = rebaseValue(form[keys[0]], base[keys[0]], next[keys[0]])
  }
  return out as unknown as ScannerForm
}
