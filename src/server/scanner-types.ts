import type { ScoredSignal } from '../shared/scanner-action-types.js'
import type { CustomKeywordGroupTargets } from '../shared/scanner-defaults.js'
import type { CompiledKeywordPattern } from '../shared/scanner-regex.js'
import type { RecentScanRun } from '../shared/scanner-run-history.js'
export type { ScoredSignal }

export interface AdminAccount {
  id: string
  username: string
  domain: string | null
  email: string
  created_at: string
  ip: string | null
  ips: { ip: string; used_at: string }[]
  confirmed: boolean
  suspended: boolean
  silenced: boolean
  disabled: boolean
  approved: boolean
  locale?: string | null
  invite_request: string | null
  invited_by_account: { id: string; username: string; domain: string | null; acct: string } | null
  // Users without an assigned role get Mastodon's built-in "everyone" role (id "-99").
  role?: { id: string; name: string } | null
  account: {
    display_name: string
    note: string
    avatar: string
    header: string
    bot: boolean
    fields: { name: string; value: string; verified_at: string | null }[]
    followers_count: number
    following_count: number
    statuses_count: number
    created_at: string
    last_status_at: string | null
  }
}

export interface MastodonStatus {
  content: string
  tags: { name: string }[]
  mentions: { id: string }[]
  created_at: string
  reblog: unknown | null
  language: string | null
  in_reply_to_id: string | null
  in_reply_to_account_id: string | null
  // Omitted when the author hides their posting app (show_application off).
  application?: { name: string } | null
}

export interface ScoreResult {
  score: number
  raw_score: number
  // Unfloored sum (can be negative), so combineScore applies the 0 floor only
  // after hook contributions; otherwise a negative signal is lost before them.
  net_score: number
  reasons: string[]
  // Machine-readable form of the fired signals, parallel to `reasons`. Persisted
  // to the action log as scan_signals so stats can group by signal key.
  signals: ScoredSignal[]
  ipqs_api_calls: number
  ipqs_cache_hits: number
  service_errors?: string[]
  ip_country_code: string | null
  dns: DomainDnsResult | null
  // Full vendor payloads for the preview UI's reputation cards. Not persisted
  // to the action log — only the scored `reasons` are.
  ip_reputation: IpReputationResult | null
  email_reputation: IpqsEmailResult | null
}

import type { DomainDnsResult, MxRecord, DomainRdapData } from '../shared/scanner-dns-types.js'
export type { DomainDnsResult, MxRecord, DomainRdapData }

export interface InstanceScannerState {
  timer: ReturnType<typeof setInterval> | null
  lastRunAt: Date | null
  lastRunAccountsChecked: number
  lastRunError: string | null
  // When lastRunError was set; lastRunAt only moves on a successful run.
  lastRunErrorAt: Date | null
  // Newest first, capped at RECENT_RUNS_LIMIT; real runs only.
  recentRuns: RecentScanRun[]
  isScanning: boolean
  isDryRunning: boolean
  rateLimitedUntil: Date | null
  // Consecutive real runs with a token-scope error; reset by a clean run.
  // See SCOPE_ERROR_STREAK_THRESHOLD in scanner.ts.
  scopeErrorStreak: number
}

export interface DryRunEntry {
  account_id: string
  username: string
  email: string
  score: number
  raw_score: number
  reasons: string[]
  predicted_action: 'none' | 'silenced' | 'frozen' | 'suspended' | 'rejected' | 'approved'
  account_status: { suspended: boolean; silenced: boolean; disabled: boolean; approved: boolean; confirmed: boolean }
  created_at: string
  domain: string | null
  ip: string | null
  ip_country_code: string | null
  ips: { ip: string; used_at: string }[]
  invite_request: string | null
  display_name: string
  bio: string
  avatar: string
  header: string
  bot: boolean
  profile_fields: { name: string; value: string; verified_at: string | null }[]
  followers_count: number
  following_count: number
  statuses_count: number
  last_status_at: string | null
  dns: DomainDnsResult | null
  ip_reputation: IpReputationResult | null
  email_reputation: IpqsEmailResult | null
}

export interface ScanRunResult {
  checked: number
  actioned: number
  dry_run: boolean
  preview: DryRunEntry[]
  ipqs_api_calls: number
  ipqs_cache_hits: number
  service_errors?: string[]
  // Non-fatal conditions worth flagging to the caller — e.g. welcome posting
  // skipped because the token lacks write:statuses. Distinct from
  // service_errors which surface upstream failures we couldn't recover from.
  warnings?: string[]
  // Fatal error that aborted the run (timeout, missing token, etc.). Mirrors
  // state.lastRunError so callers can surface the failure inline instead of
  // forcing the user to find the top-of-page banner.
  error?: string
}

import type { CommercialKeywordListConfig, CustomKeywordGroupConfig, FraudBand, UnconfirmedEmailBand, DecorativeBand, DomainAgeBand, IpCountBand, MxProviderEntry } from '../shared/scanner-defaults.js'
import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig } from '../shared/scanner-signal-configs.js'
import type { IpqsEmailResult, IpqsIpResult } from './scanner-dns.js'
export type { IpqsEmailResult, IpqsIpResult }
import type { IpReputationResult, EmailReputationResult } from '../shared/scanner-reputation-types.js'
export type { IpReputationResult, EmailReputationResult }

// Snapshot of all external API responses for a single account.
// When present in ScoringOptions, scoreAccount skips all live HTTP calls.
export interface PrefetchedResponses {
  statuses: MastodonStatus[]
  tor_exit: boolean
  ipqs_email: IpqsEmailResult | null
  ipqs_ip: IpqsIpResult | null
  // null means the domain was a top email domain and DNS checks were skipped
  domain_reachable: boolean | null
  domain_mx: DomainDnsResult | null
  stop_forum_spam: number | null
  gravatar: boolean | null
  first_following: { acct: string } | null
}


export interface ScoringOptions {
  suspiciousTlds?: { enabled: boolean; tlds?: Set<string>; score: number }
  commonTlds?: { enabled: boolean; tlds?: Set<string>; score: number }
  notCommonProviderDomains?: Set<string>
  disposableCustomDomains?: Set<string>
  knownVpsHostKeywords?: string[]
  // Autonomous System Numbers to treat as VPS/hosting networks (feeds knownVpsHost).
  // Opt-in: undefined/empty means no ASN is blocked.
  asnBlocklist?: number[]
  subdomain?: { enabled: boolean; score: number }
  nightSignup?: { enabled: boolean; score: number }
  languageCheck?: { enabled: boolean; score: number }
  homoglyphMatching?: { enabled: boolean }
  noAvatar?: { enabled: boolean; score: number }
  emptyBio?: { enabled: boolean; score: number }
  noHeader?: { enabled: boolean; score: number }
  noPosts?: { enabled: boolean; score: number }
  paymentDomains?: { enabled: boolean; domains?: Set<string>; score: number }
  commercialDomains?: { enabled: boolean; domains?: Set<string>; score: number }
  commercialKeywordLists?: CommercialKeywordListConfig[]
  customKeywordGroups?: CustomKeywordGroupConfig[]
  ipqsApiKey?: string
  ipVendor?: 'ipqs' | 'abuseipdb'
  sfsRegion?: 'global' | 'eu'
  // fraudScore.bands MUST be sorted by threshold descending — buildScoringOptions
  // does this once per scan so per-account scorers can short-circuit on first match.
  ipqsEmail?: {
    honeypot: { enabled: boolean; score: number }
    spamTrap: { enabled: boolean; score: number }
    disposable: { enabled: boolean; score: number }
    fraudScore: { enabled: boolean; bands: FraudBand[] }
    recentAbuse: { enabled: boolean; score: number }
    leaked: { enabled: boolean; score: number }
  }
  ipqsIp?: {
    bot: { enabled: boolean; score: number }
    fraudScore: { enabled: boolean; bands: FraudBand[] }
    proxy: { enabled: boolean; score: number }
    vpn: { enabled: boolean; score: number }
    recentAbuse: { enabled: boolean; score: number }
    country: { enabled: boolean; entries: import('../shared/scanner-defaults.js').CountryEntry[]; defaultScore: number | null }
  }
  usernameSignals?: UsernameSignalsConfig
  emailSignals?: EmailSignalsConfig
  accountSignals?: AccountSignalsConfig
  activitySignals?: ActivitySignalsConfig
  postSignals?: PostSignalsConfig
  ipSignals?: IpSignalsConfig
  prefetched?: PrefetchedResponses
  compiledRegexes?: {
    // null when the domain list is empty — callers must treat as "never matches"
    paymentRe: RegExp | null
    commercialRe: RegExp | null
    kwPatterns: Array<{ label: string; score: number; pattern: RegExp }>
    customGroupPatterns: Array<{ label: string; score: number; pattern: CompiledKeywordPattern; targets: CustomKeywordGroupTargets }>
  }
  inviteChain?: { enabled: boolean; score: number; actionedInviterIds?: Set<string> }
  unconfirmedEmail?: { enabled: boolean; bands: UnconfirmedEmailBand[] }
  decorativeScript?: { enabled: boolean; bands: DecorativeBand[] }
  domainAge?: { enabled: boolean; bands: DomainAgeBand[] }
  multipleIps?: { enabled: boolean; bands: IpCountBand[] }
  multipleCountries?: { enabled: boolean; bands: IpCountBand[] }
  // vendor calls multipleCountries may still make this run; shared across accounts
  countryLookupBudget?: { remaining: number }
  mxCustomProviders?: { enabled: boolean; entries: MxProviderEntry[] }
}
