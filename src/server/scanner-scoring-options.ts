import type { ScoringOptions } from './scanner-types.js'
import type { ScannerConfig } from './db/index.js'
import { getInstanceSetting } from './db/index.js'
import {
  DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS,
  DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS,
} from '../shared/scanner-signal-configs.js'
import { DEFAULT_COMMERCIAL_KEYWORD_LISTS, DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_DOMAINS, DEFAULT_EMAIL_FRAUD_BANDS, DEFAULT_IP_FRAUD_BANDS } from '../shared/scanner-defaults.js'

export const DEFAULT_THRESHOLDS = {
  silence_threshold: 70,
  silence_enabled: true,
  freeze_threshold: 90,
  freeze_enabled: true,
  suspend_threshold: 95,
  suspend_enabled: false,
} as const

export const DEFAULT_SCORING_OPTIONS: ScoringOptions = {
  suspiciousTlds: { enabled: true, score: 30 },
  commonTlds: { enabled: true, score: 30 },
  subdomain: { enabled: true, score: 25 },
  nightSignup: { enabled: true, score: 35 },
  languageCheck: { enabled: true, score: 30 },
  noAvatar: { enabled: false, score: 10 },
  emptyBio: { enabled: false, score: 8 },
  noHeader: { enabled: false, score: 5 },
  noPosts: { enabled: false, score: 5 },
  paymentDomains: { enabled: true, score: 20 },
  commercialDomains: { enabled: true, score: 8 },
  ipqsEmail: {
    honeypot: { enabled: true, score: 50 },
    spamTrap: { enabled: true, score: 40 },
    disposable: { enabled: true, score: 35 },
    fraudScore: { enabled: true, bands: DEFAULT_EMAIL_FRAUD_BANDS },
    recentAbuse: { enabled: true, score: 20 },
    leaked: { enabled: true, score: 2 },
  },
  ipqsIp: {
    bot: { enabled: true, score: 35 },
    fraudScore: { enabled: true, bands: DEFAULT_IP_FRAUD_BANDS },
    proxy: { enabled: true, score: 15 },
    vpn: { enabled: true, score: 10 },
    recentAbuse: { enabled: true, score: 15 },
    country: { enabled: false, entries: [] },
  },
  usernameSignals: DEFAULT_USERNAME_SIGNALS,
  emailSignals: DEFAULT_EMAIL_SIGNALS,
  accountSignals: DEFAULT_ACCOUNT_SIGNALS,
  activitySignals: DEFAULT_ACTIVITY_SIGNALS,
  postSignals: DEFAULT_POST_SIGNALS,
  ipSignals: DEFAULT_IP_SIGNALS,
  inviteChain: { enabled: true, score: 20 },
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Builds a hostname-anchored regex from a list of domains. Returns null for an empty list
// (callers must treat null as "never matches" — see #scanner-scoring review for the empty-list bug).
// The leading/trailing guards mean "paypal.com" matches "paypal.com" and "https://paypal.com/foo"
// but not "thepaypal.com" or "paypal.com.evil.com".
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
    const escaped = words.map(escapeRegex)
    kwPatterns.push({
      label: list.label,
      score: list.score,
      pattern: wordBoundary
        ? new RegExp(`\\b(${escaped.join('|')})\\b`, 'gi')
        : new RegExp(escaped.join('|'), 'gi'),
    })
  }

  const customGroupPatterns: NonNullable<ScoringOptions['compiledRegexes']>['customGroupPatterns'] = []
  for (const g of (config.custom_keyword_groups ?? [])) {
    if (!g.enabled || !g.words.length) continue
    const escaped = g.words.map(escapeRegex)
    customGroupPatterns.push({
      label: g.label,
      score: g.score,
      pattern: new RegExp(`\\b(${escaped.join('|')})\\b`, 'gi'),
    })
  }

  return {
    paymentRe: buildDomainRegex(paymentDomains),
    commercialRe: buildDomainRegex(commercialDomains),
    kwPatterns,
    customGroupPatterns,
  }
}

export function buildScoringOptions(config: ScannerConfig, ipqsApiKey?: string, ipVendor?: 'ipqs' | 'abuseipdb'): ScoringOptions {
  return {
    suspiciousTlds: {
      enabled: config.suspicious_tlds_enabled,
      tlds: config.suspicious_tlds_custom ? new Set(config.suspicious_tlds_custom) : undefined,
      score: config.suspicious_tlds_score,
    },
    notCommonProviderDomains: config.not_common_provider_custom ? new Set(config.not_common_provider_custom) : undefined,
    commonTlds: {
      enabled: config.common_tlds_enabled,
      tlds: config.common_tlds_custom ? new Set(config.common_tlds_custom) : undefined,
      score: config.common_tlds_score,
    },
    subdomain: { enabled: config.subdomain_enabled, score: config.subdomain_score },
    nightSignup: { enabled: config.night_signup_enabled, score: config.night_signup_score },
    languageCheck: { enabled: config.language_check_enabled, score: config.language_check_score },
    homoglyphMatching: { enabled: config.homoglyph_matching_enabled },
    noAvatar: { enabled: config.no_avatar_enabled, score: config.no_avatar_score },
    emptyBio: { enabled: config.empty_bio_enabled, score: config.empty_bio_score },
    noHeader: { enabled: config.no_header_enabled, score: config.no_header_score },
    noPosts: { enabled: config.no_posts_enabled, score: config.no_posts_score },
    paymentDomains: {
      enabled: config.payment_domains_enabled,
      domains: config.payment_domains_custom ? new Set(config.payment_domains_custom) : undefined,
      score: config.payment_domains_score,
    },
    commercialDomains: {
      enabled: config.commercial_domains_enabled,
      domains: config.commercial_domains_custom ? new Set(config.commercial_domains_custom) : undefined,
      score: config.commercial_domains_score,
    },
    commercialKeywordLists: config.commercial_keyword_lists ?? undefined,
    customKeywordGroups: config.custom_keyword_groups ?? undefined,
    ipqsApiKey,
    ipVendor,
    ipqsEmail: {
      honeypot: { enabled: config.ipqs_email_honeypot_enabled, score: config.ipqs_email_honeypot_score },
      spamTrap: { enabled: config.ipqs_email_spam_trap_enabled, score: config.ipqs_email_spam_trap_score },
      disposable: { enabled: config.ipqs_email_disposable_enabled, score: config.ipqs_email_disposable_score },
      fraudScore: { enabled: config.ipqs_email_fraud_enabled, bands: [...config.ipqs_email_fraud_bands].sort((a, b) => b.threshold - a.threshold) },
      recentAbuse: { enabled: config.ipqs_email_recent_abuse_enabled, score: config.ipqs_email_recent_abuse_score },
      leaked: { enabled: config.ipqs_email_leaked_enabled, score: config.ipqs_email_leaked_score },
    },
    ipqsIp: {
      bot: { enabled: config.ipqs_ip_bot_enabled, score: config.ipqs_ip_bot_score },
      fraudScore: { enabled: config.ipqs_ip_fraud_enabled, bands: [...config.ipqs_ip_fraud_bands].sort((a, b) => b.threshold - a.threshold) },
      proxy: { enabled: config.ipqs_ip_proxy_enabled, score: config.ipqs_ip_proxy_score },
      vpn: { enabled: config.ipqs_ip_vpn_enabled, score: config.ipqs_ip_vpn_score },
      recentAbuse: { enabled: config.ipqs_ip_recent_abuse_enabled, score: config.ipqs_ip_recent_abuse_score },
      country: { enabled: config.ipqs_ip_country_enabled, entries: config.ipqs_ip_country_entries ?? [] },
    },
    usernameSignals: config.username_signals,
    emailSignals: config.email_signals,
    accountSignals: config.account_signals,
    activitySignals: config.activity_signals,
    postSignals: config.post_signals,
    ipSignals: config.ip_signals,
    compiledRegexes: buildCompiledRegexes(config),
    inviteChain: { enabled: config.invite_chain_enabled, score: config.invite_chain_score },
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
