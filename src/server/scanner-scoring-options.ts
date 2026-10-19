import type { ScoringOptions } from './scanner-types.js'
import type { ScannerConfig } from './db/index.js'
import { getInstanceSetting } from './db/index.js'
import {
  DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS,
  DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS,
  DEFAULT_IPQS_EMAIL_SIGNALS, DEFAULT_IPQS_IP_SIGNALS, DEFAULT_MISC_SIGNALS,
} from '../shared/scanner-signal-configs.js'
import { DEFAULT_COMMERCIAL_KEYWORD_LISTS, DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_DOMAINS, MAX_COUNTRY_LOOKUPS_PER_RUN } from '../shared/scanner-defaults.js'
import type { FraudBand, IpCountBand } from '../shared/scanner-defaults.js'
import { buildKeywordPattern } from '../shared/scanner-text-normalize.js'
import { compileRegexGroup, type CompiledKeywordPattern } from '../shared/scanner-regex.js'

export const DEFAULT_THRESHOLDS = {
  silence_threshold: 70,
  silence_enabled: true,
  freeze_threshold: 90,
  freeze_enabled: true,
  suspend_threshold: 95,
  suspend_enabled: false,
} as const

export const DEFAULT_SCORING_OPTIONS: ScoringOptions = {
  suspiciousTlds: DEFAULT_MISC_SIGNALS.suspiciousTlds,
  commonTlds: DEFAULT_MISC_SIGNALS.commonTlds,
  subdomain: DEFAULT_MISC_SIGNALS.subdomain,
  nightSignup: DEFAULT_MISC_SIGNALS.nightSignup,
  languageCheck: DEFAULT_MISC_SIGNALS.languageCheck,
  homoglyphMatching: DEFAULT_MISC_SIGNALS.homoglyphMatching,
  noAvatar: DEFAULT_MISC_SIGNALS.noAvatar,
  emptyBio: DEFAULT_MISC_SIGNALS.emptyBio,
  noHeader: DEFAULT_MISC_SIGNALS.noHeader,
  noPosts: DEFAULT_MISC_SIGNALS.noPosts,
  paymentDomains: DEFAULT_MISC_SIGNALS.paymentDomains,
  commercialDomains: DEFAULT_MISC_SIGNALS.commercialDomains,
  ipqsEmail: DEFAULT_IPQS_EMAIL_SIGNALS,
  ipqsIp: DEFAULT_IPQS_IP_SIGNALS,
  usernameSignals: DEFAULT_USERNAME_SIGNALS,
  emailSignals: DEFAULT_EMAIL_SIGNALS,
  accountSignals: DEFAULT_ACCOUNT_SIGNALS,
  activitySignals: DEFAULT_ACTIVITY_SIGNALS,
  postSignals: DEFAULT_POST_SIGNALS,
  ipSignals: DEFAULT_IP_SIGNALS,
  inviteChain: DEFAULT_MISC_SIGNALS.inviteChain,
  unconfirmedEmail: DEFAULT_MISC_SIGNALS.unconfirmedEmail,
  decorativeScript: DEFAULT_MISC_SIGNALS.decorativeScript,
  domainAge: DEFAULT_MISC_SIGNALS.domainAge,
  multipleIps: DEFAULT_MISC_SIGNALS.multipleIps,
  multipleCountries: DEFAULT_MISC_SIGNALS.multipleCountries,
  mxCustomProviders: DEFAULT_MISC_SIGNALS.mxCustomProviders,
}

// Builds a hostname-anchored regex from a list of domains. Returns null
// for an empty list (callers must treat null as "never matches"). Guards
// mean "paypal.com" matches "paypal.com"/"https://paypal.com/foo" but not
// "thepaypal.com".
function buildDomainRegex(domains: readonly string[]): RegExp | null {
  if (!domains.length) return null
  const escaped = domains.map((d) => d.replace(/\./g, '\\.'))
  return new RegExp(`(?:^|[^\\w.-])(?:${escaped.join('|')})(?:$|[^\\w])`, 'i')
}

function buildCompiledRegexes(config: ScannerConfig): NonNullable<ScoringOptions['compiledRegexes']> {
  const paymentDomains = config.payment_domains_custom ?? DEFAULT_PAYMENT_DOMAINS
  const commercialDomains = config.commercial_domains_custom ?? DEFAULT_COMMERCIAL_DOMAINS
  const kwLists = config.commercial_keyword_lists
    ?? DEFAULT_COMMERCIAL_KEYWORD_LISTS.map(l => ({ code: l.code, label: l.label, enabled: true, score: 12, custom: null }))
  const defaultKwMap = new Map(DEFAULT_COMMERCIAL_KEYWORD_LISTS.map(l => [l.code, l]))

  const kwPatterns: NonNullable<ScoringOptions['compiledRegexes']>['kwPatterns'] = []
  for (const list of kwLists) {
    if (!list.enabled) continue
    const defaultDef = defaultKwMap.get(list.code)
    const words = list.custom ?? defaultDef?.words ?? []
    if (!words.length) continue
    const wordBoundary = defaultDef?.wordBoundary ?? true
    kwPatterns.push({
      label: list.label,
      score: list.score,
      pattern: buildKeywordPattern(words, wordBoundary),
    })
  }

  const customGroupPatterns: NonNullable<ScoringOptions['compiledRegexes']>['customGroupPatterns'] = []
  for (const g of (config.custom_keyword_groups ?? [])) {
    if (!g.enabled || !g.words.length) continue
    let pattern: CompiledKeywordPattern
    if (g.useRegex) {
      const re2 = compileRegexGroup(g.words)
      if (!re2) continue  // every line invalid/too large — nothing to match
      pattern = { kind: 're2', value: re2 }
    } else {
      pattern = { kind: 'native', value: buildKeywordPattern(g.words, g.wordBoundary ?? true) }
    }
    customGroupPatterns.push({
      label: g.label,
      score: g.score,
      pattern,
      targets: g.targets ?? { displayName: true, bio: true, posts: true },
    })
  }

  return {
    paymentRe: buildDomainRegex(paymentDomains),
    commercialRe: buildDomainRegex(commercialDomains),
    kwPatterns,
    customGroupPatterns,
  }
}

// Fraud-band arrays are stored in whatever order the client last saved them;
// scoring wants highest threshold first so it can early-out on the first match.
const byThresholdDesc = (bands: FraudBand[]): FraudBand[] => [...bands].sort((a, b) => b.threshold - a.threshold)

const sortCountBands = (bands: IpCountBand[]): IpCountBand[] => [...bands].sort((a, b) => b.score - a.score || b.count - a.count)

export function buildScoringOptions(
  config: ScannerConfig, ipqsApiKey?: string, ipVendor?: 'ipqs' | 'abuseipdb', sfsRegion?: 'global' | 'eu'
): ScoringOptions {
  const misc = config.misc_signals
  return {
    suspiciousTlds: {
      ...misc.suspiciousTlds,
      tlds: config.suspicious_tlds_custom ? new Set(config.suspicious_tlds_custom) : undefined,
    },
    notCommonProviderDomains: config.not_common_provider_custom ? new Set(config.not_common_provider_custom) : undefined,
    disposableCustomDomains: config.disposable_custom ? new Set(config.disposable_custom) : undefined,
    knownVpsHostKeywords: config.known_vps_host_keywords_custom ?? undefined,
    // Stored as strings (reusing the custom-list machinery); parse to positive
    // integers here so a stray non-numeric entry can never match a real ASN.
    asnBlocklist: config.asn_blocklist_custom
      ? config.asn_blocklist_custom.map((s) => Number(String(s).trim().replace(/^as/i, '').trim())).filter((n) => Number.isInteger(n) && n > 0)
      : undefined,
    commonTlds: {
      ...misc.commonTlds,
      tlds: config.common_tlds_custom ? new Set(config.common_tlds_custom) : undefined,
    },
    subdomain: misc.subdomain,
    nightSignup: misc.nightSignup,
    languageCheck: misc.languageCheck,
    homoglyphMatching: misc.homoglyphMatching,
    noAvatar: misc.noAvatar,
    emptyBio: misc.emptyBio,
    noHeader: misc.noHeader,
    noPosts: misc.noPosts,
    paymentDomains: {
      ...misc.paymentDomains,
      domains: config.payment_domains_custom ? new Set(config.payment_domains_custom) : undefined,
    },
    commercialDomains: {
      ...misc.commercialDomains,
      domains: config.commercial_domains_custom ? new Set(config.commercial_domains_custom) : undefined,
    },
    commercialKeywordLists: config.commercial_keyword_lists ?? undefined,
    customKeywordGroups: config.custom_keyword_groups ?? undefined,
    ipqsApiKey,
    ipVendor,
    sfsRegion,
    ipqsEmail: {
      ...config.ipqs_email_signals,
      fraudScore: { ...config.ipqs_email_signals.fraudScore, bands: byThresholdDesc(config.ipqs_email_signals.fraudScore.bands) },
    },
    ipqsIp: {
      ...config.ipqs_ip_signals,
      fraudScore: { ...config.ipqs_ip_signals.fraudScore, bands: byThresholdDesc(config.ipqs_ip_signals.fraudScore.bands) },
    },
    usernameSignals: config.username_signals,
    emailSignals: config.email_signals,
    accountSignals: config.account_signals,
    activitySignals: config.activity_signals,
    postSignals: config.post_signals,
    ipSignals: config.ip_signals,
    compiledRegexes: buildCompiledRegexes(config),
    inviteChain: misc.inviteChain,
    unconfirmedEmail: {
      ...misc.unconfirmedEmail,
      bands: [...misc.unconfirmedEmail.bands].sort((a, b) => b.hours - a.hours),
    },
    decorativeScript: {
      ...misc.decorativeScript,
      // Sort by threshold descending so the first match is the highest tier;
      // break ties on score descending so a duplicate % deterministically awards
      // the higher score rather than whichever happened to be listed first.
      bands: [...misc.decorativeScript.bands].sort((a, b) => b.threshold - a.threshold || b.score - a.score),
    },
    domainAge: {
      ...misc.domainAge,
      // Ascending so the first match is the tightest tier the domain still
      // falls under; break ties on score descending, as for decorativeScript.
      bands: [...misc.domainAge.bands].sort((a, b) => a.days - b.days || b.score - a.score),
    },
    // By score descending, so the first match is the highest-scoring tier
    // reached; windowed tiers don't order by count alone.
    multipleIps: { ...misc.multipleIps, bands: sortCountBands(misc.multipleIps.bands) },
    multipleCountries: { ...misc.multipleCountries, bands: sortCountBands(misc.multipleCountries.bands) },
    // Fresh per call: each scan run builds its options once.
    countryLookupBudget: { remaining: MAX_COUNTRY_LOOKUPS_PER_RUN },
    mxCustomProviders: misc.mxCustomProviders,
  }
}

export function predictedAction(
  score: number,
  thresholds: typeof DEFAULT_THRESHOLDS | Pick<ScannerConfig, 'silence_threshold' | 'silence_enabled' | 'freeze_threshold' | 'freeze_enabled' | 'suspend_threshold' | 'suspend_enabled'>
): 'none' | 'silenced' | 'frozen' | 'suspended' {
  if (thresholds.suspend_enabled && score >= thresholds.suspend_threshold) return 'suspended'
  if (thresholds.freeze_enabled && score >= thresholds.freeze_threshold) return 'frozen'
  if (thresholds.silence_enabled && score >= thresholds.silence_threshold) return 'silenced'
  return 'none'
}

export function getActiveIpReputationConfig(instanceUrl: string): { apiKey: string | undefined; vendor: 'ipqs' | 'abuseipdb' | undefined } {
  const vendor = getInstanceSetting(instanceUrl, 'ip_reputation_vendor') as 'ipqs' | 'abuseipdb' | null
  if (vendor === 'abuseipdb') {
    const enabled = getInstanceSetting(instanceUrl, 'abuseipdb_enabled') !== '0'
    const key = getInstanceSetting(instanceUrl, 'abuseipdb_api_key')
    const apiKey = enabled && key ? key : undefined
    return { apiKey, vendor: apiKey ? 'abuseipdb' : undefined }
  }
  // default to ipqs
  const enabled = getInstanceSetting(instanceUrl, 'ipqs_enabled') !== '0'
  const key = getInstanceSetting(instanceUrl, 'ipqs_api_key')
  const apiKey = enabled && key ? key : undefined
  return { apiKey, vendor: apiKey ? 'ipqs' : undefined }
}

export function getSfsRegion(instanceUrl: string): 'global' | 'eu' {
  return getInstanceSetting(instanceUrl, 'sfs_region') === 'eu' ? 'eu' : 'global'
}
