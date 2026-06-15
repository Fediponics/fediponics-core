import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import type { FraudBand, CountryEntry } from '../../../shared/scanner-defaults.ts'
import type { DomainDnsResult } from '../../../shared/scanner-dns-types.ts'

export type IpqsEmailState = {
  honeypotEnabled: boolean; honeypotScore: number
  spamTrapEnabled: boolean; spamTrapScore: number
  disposableEnabled: boolean; disposableScore: number
  fraudEnabled: boolean; fraudBands: FraudBand[]
  recentAbuseEnabled: boolean; recentAbuseScore: number
  leakedEnabled: boolean; leakedScore: number
}

export type IpqsIpState = {
  botEnabled: boolean; botScore: number
  fraudEnabled: boolean; fraudBands: FraudBand[]
  proxyEnabled: boolean; proxyScore: number
  vpnEnabled: boolean; vpnScore: number
  recentAbuseEnabled: boolean; recentAbuseScore: number
  countryEnabled: boolean; countryEntries: CountryEntry[]
}

export interface ScannerConfig {
  enabled: boolean
  interval_minutes: number
  silence_threshold: number
  silence_enabled: boolean
  freeze_threshold: number
  freeze_enabled: boolean
  suspend_threshold: number
  suspend_enabled: boolean
  max_account_age_days: number
  last_run_at: string | null
  last_run_accounts_checked: number
  last_run_error: string | null
  rate_limited_until: string | null
  last_run_checked: number | null
  last_run_actioned: number | null
  last_run_ipqs_api_calls: number | null
  last_run_ipqs_cache_hits: number | null
  last_run_ipqs_error: string | null
  last_run_service_errors: string[] | null
  is_scanning: boolean
  is_dry_running: boolean
  timezone: string | null
  suspicious_tlds_enabled: boolean
  suspicious_tlds_score: number
  suspicious_tlds_custom: string[] | null
  not_common_provider_custom: string[] | null
  common_tlds_enabled: boolean
  common_tlds_score: number
  common_tlds_custom: string[] | null
  subdomain_enabled: boolean
  subdomain_score: number
  night_signup_enabled: boolean
  night_signup_score: number
  language_check_enabled: boolean
  language_check_score: number
  homoglyph_matching_enabled: boolean
  no_avatar_enabled: boolean
  no_avatar_score: number
  empty_bio_enabled: boolean
  empty_bio_score: number
  no_header_enabled: boolean
  no_header_score: number
  no_posts_enabled: boolean
  no_posts_score: number
  invite_chain_enabled: boolean
  invite_chain_score: number
  payment_domains_enabled: boolean
  payment_domains_score: number
  payment_domains_custom: string[] | null
  commercial_domains_enabled: boolean
  commercial_domains_score: number
  commercial_domains_custom: string[] | null
  commercial_keyword_lists: import('../../../shared/scanner-defaults.ts').CommercialKeywordListConfig[] | null
  custom_keyword_groups: import('../../../shared/scanner-defaults.ts').CustomKeywordGroupConfig[] | null
  interval_enabled: boolean
  ipqs_email_honeypot_enabled: boolean
  ipqs_email_honeypot_score: number
  ipqs_email_spam_trap_enabled: boolean
  ipqs_email_spam_trap_score: number
  ipqs_email_disposable_enabled: boolean
  ipqs_email_disposable_score: number
  ipqs_email_fraud_enabled: boolean
  ipqs_email_fraud_bands: FraudBand[]
  ipqs_email_recent_abuse_enabled: boolean
  ipqs_email_recent_abuse_score: number
  ipqs_email_leaked_enabled: boolean
  ipqs_email_leaked_score: number
  ipqs_ip_bot_enabled: boolean
  ipqs_ip_bot_score: number
  ipqs_ip_fraud_enabled: boolean
  ipqs_ip_fraud_bands: FraudBand[]
  ipqs_ip_proxy_enabled: boolean
  ipqs_ip_proxy_score: number
  ipqs_ip_vpn_enabled: boolean
  ipqs_ip_vpn_score: number
  ipqs_ip_recent_abuse_enabled: boolean
  ipqs_ip_recent_abuse_score: number
  ipqs_ip_country_enabled: boolean
  ipqs_ip_country_entries: CountryEntry[] | null
  username_signals: UsernameSignalsConfig
  email_signals: EmailSignalsConfig
  account_signals: AccountSignalsConfig
  activity_signals: ActivitySignalsConfig
  post_signals: PostSignalsConfig
  ip_signals: IpSignalsConfig
  welcome_post_enabled: boolean
  welcome_post_template: string | null
  welcome_post_visibility: 'public' | 'unlisted' | 'private' | 'direct'
  welcome_post_min_interaction_seconds: number
  welcome_post_too_fast_reply_enabled: boolean
  welcome_post_too_fast_reply_score: number
  welcome_post_too_fast_fav_enabled: boolean
  welcome_post_too_fast_fav_score: number
  welcome_post_too_fast_boost_enabled: boolean
  welcome_post_too_fast_boost_score: number
  public_scanner_profile: boolean
  ephemeral_token_mode: boolean
  silence_action_message: string | null
  freeze_action_message: string | null
  suspend_action_message: string | null
  ip_reputation_vendor: 'ipqs' | 'abuseipdb'
  ipqs_enabled: boolean
  abuseipdb_enabled: boolean
  // Server-computed: count of tokens for this instance whose sessions expired
  // without an explicit logout. Only non-zero when ephemeral mode is on.
  orphan_token_count: number
}

export interface WebhookInfo {
  webhook_active: boolean
  webhook_url: string | null
  webhook_base_url_configured: boolean
}

export interface AccountStatus {
  suspended: boolean
  silenced: boolean
  disabled: boolean
  approved: boolean
  confirmed: boolean
}

export interface ScanEntry {
  account_id: string
  username: string
  email: string | null
  score: number
  raw_score?: number
  reasons: string[]
  predicted_action: 'none' | 'silenced' | 'frozen' | 'suspended'
  account_status: AccountStatus | null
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
}

export interface ScanRunResult {
  checked: number
  actioned: number
  dry_run: boolean
  preview: ScanEntry[]
  ipqs_api_calls: number
  ipqs_cache_hits: number
  ipqs_error?: string
  service_errors?: string[]
  error?: string
}

export interface AccountScanResult {
  instance_id: number
  account_id: string
  scan_run_id: number
  username: string | null
  score: number
  raw_score: number
  reasons: string[]
  predicted_action: 'none' | 'silenced' | 'frozen' | 'suspended'
  did_action: boolean
  account_status: AccountStatus
  scanned_at: number
  scan_ip_country: string | null
  dns: DomainDnsResult | null
}

export interface TestSuiteStatus {
  available: boolean
  total: number
  labeled: number
}

export interface TestSuiteAccountResult {
  account_id: string
  username: string
  email: string | null
  label: 'flag' | 'pass' | null
  note?: string
  default_score: number
  default_reasons: string[]
  default_action: 'none' | 'silenced' | 'frozen' | 'suspended'
  current_score: number
  current_reasons: string[]
  current_action: 'none' | 'silenced' | 'frozen' | 'suspended'
  default_correct: boolean | null
  current_correct: boolean | null
}

export interface TestSuiteMetrics {
  tp: number; fp: number; tn: number; fn: number
  precision: number; recall: number; f1: number
}

export interface ScannerStatsPeriod {
  runs: number
  checked: number
  actioned: number
  silenced: number
  frozen: number
  suspended: number
  ipqs_api_calls: number
  ipqs_cache_hits: number
}

export interface ScannerStats {
  today: ScannerStatsPeriod
  week: ScannerStatsPeriod
  month: ScannerStatsPeriod
  year: ScannerStatsPeriod
  total: ScannerStatsPeriod
}

export interface ScannerStatsHistoryRow extends ScannerStatsPeriod {
  period: string
}

export interface TestSuiteResult {
  accounts: TestSuiteAccountResult[]
  default_metrics: TestSuiteMetrics
  current_metrics: TestSuiteMetrics
}
