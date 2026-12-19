import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig, IpqsEmailSignalsConfig, IpqsIpSignalsConfig, MiscSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import type { FraudBand, CountryEntry } from '../../../shared/scanner-defaults.ts'
import type { DomainDnsResult } from '../../../shared/scanner-dns-types.ts'
import type { IpReputationResult, EmailReputationResult } from '../../../shared/scanner-reputation-types.ts'
import type { RecentScanRun } from '../../../shared/scanner-run-history.ts'
export type { IpReputationResult, EmailReputationResult }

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
  countryEnabled: boolean; countryEntries: CountryEntry[]; countryDefaultScore: number | null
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
  reject_threshold: number
  reject_enabled: boolean
  approve_threshold: number
  approve_enabled: boolean
  max_account_age_days: number
  last_run_at: string | null
  last_run_accounts_checked: number
  last_run_error: string | null
  last_run_error_at?: string | null
  recent_runs?: RecentScanRun[]
  rate_limited_until: string | null
  last_run_checked: number | null
  last_run_actioned: number | null
  last_run_ipqs_api_calls: number | null
  last_run_ipqs_cache_hits: number | null
  last_run_ipqs_error: string | null
  last_run_service_errors: string[] | null
  last_run_warnings: string[] | null
  is_scanning: boolean
  is_dry_running: boolean
  timezone: string | null
  suspicious_tlds_custom: string[] | null
  not_common_provider_custom: string[] | null
  disposable_custom: string[] | null
  known_vps_host_keywords_custom: string[] | null
  asn_blocklist_custom: string[] | null
  common_tlds_custom: string[] | null
  payment_domains_custom: string[] | null
  commercial_domains_custom: string[] | null
  commercial_keyword_lists: import('../../../shared/scanner-defaults.ts').CommercialKeywordListConfig[] | null
  custom_keyword_groups: import('../../../shared/scanner-defaults.ts').CustomKeywordGroupConfig[] | null
  interval_enabled: boolean
  ipqs_email_signals: IpqsEmailSignalsConfig
  ipqs_ip_signals: IpqsIpSignalsConfig
  misc_signals: MiscSignalsConfig
  username_signals: UsernameSignalsConfig
  email_signals: EmailSignalsConfig
  account_signals: AccountSignalsConfig
  activity_signals: ActivitySignalsConfig
  post_signals: PostSignalsConfig
  ip_signals: IpSignalsConfig
  public_scanner_profile: boolean
  ephemeral_token_mode: boolean
  silence_action_message: string | null
  freeze_action_message: string | null
  suspend_action_message: string | null
  ip_reputation_vendor: 'ipqs' | 'abuseipdb'
  ipqs_enabled: boolean
  abuseipdb_enabled: boolean
  sfs_region: 'global' | 'eu'
  // Server-computed: count of tokens for this instance whose sessions expired
  // without an explicit logout. Only non-zero when ephemeral mode is on.
  orphan_token_count: number
  // The scanner's chosen token; a change means the account picker is stale.
  scanner_token_id?: string | null
}

export interface WebhookInfo {
  webhook_active: boolean
  webhook_url: string | null
  webhook_base_url_configured: boolean
}

export type { WebhookDeliveryOutcome, WebhookDelivery } from '../../../shared/webhook-types.ts'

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
  predicted_action: 'none' | 'silenced' | 'frozen' | 'suspended' | 'rejected' | 'approved'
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
  ip_reputation: IpReputationResult | null
  email_reputation: EmailReputationResult | null
}

export interface ScanRunResult {
  checked: number
  actioned: number
  dry_run: boolean
  preview: ScanEntry[]
  // Dry runs: sent back with an action taken from these results, so its log entry gets this run's scores.
  scores_ref?: string
  ipqs_api_calls: number
  ipqs_cache_hits: number
  ipqs_error?: string
  service_errors?: string[]
  warnings?: string[]
  error?: string
}

export interface AccountScanResult {
  instance_id: string
  account_id: string
  scan_run_id: number
  username: string | null
  score: number
  raw_score: number
  reasons: string[]
  predicted_action: 'none' | 'silenced' | 'frozen' | 'suspended' | 'rejected' | 'approved'
  did_action: boolean
  account_status: AccountStatus
  scanned_at: number
  scan_ip_country: string | null
  invite_request: string | null
  dns: DomainDnsResult | null
  ip_reputation: IpReputationResult | null
  email_reputation: EmailReputationResult | null
}

export interface ScannerStatsPeriod {
  runs: number
  checked: number
  actioned: number
  silenced: number
  frozen: number
  suspended: number
  rejected: number
  approved: number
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
