// IP/email reputation payload shape shared between the scoring pipeline, the
// persisted Review Log / Action Log rows, and the client-side preview cards —
// normalized the same way regardless of which vendor (IPQS or AbuseIPDB)
// produced it.
export interface IpReputationResult {
  vendor: 'ipqs' | 'abuseipdb'
  fraud_score: number
  proxy: boolean
  vpn: boolean
  tor: boolean
  bot_status: boolean
  recent_abuse: boolean
  country_code: string | null
  isp: string | null
  domain: string | null
  // Usage classification: AbuseIPDB usageType or IPQS connection_type, normalized.
  // Optional/null for rows persisted before this field existed.
  usage_type?: string | null
  // AbuseIPDB abuse-report volume (total + distinct reporters) within the lookback.
  total_reports?: number | null
  distinct_reporters?: number | null
  // IPQS abuse frequency bucket ("high" | "medium" | "low" | "none").
  abuse_velocity?: string | null
  // IPQS "currently active" anonymization flags (stronger than passive proxy/vpn/tor).
  active_vpn?: boolean | null
  active_tor?: boolean | null
  // AbuseIPDB whitelist membership; reputation penalties are suppressed for these.
  is_whitelisted?: boolean | null
  // Autonomous System Number of the IP's network.
  asn?: number | null
  // IPQS mobile-carrier flag.
  mobile?: boolean | null
  // AbuseIPDB reverse-DNS hostnames.
  hostnames?: string[] | null
  // IPQS search-engine-crawler flag.
  is_crawler?: boolean | null
  // AbuseIPDB timestamp of the most recent abuse report (ISO-8601).
  last_reported_at?: string | null
}

export interface EmailReputationResult {
  fraud_score: number
  disposable: boolean
  honeypot: boolean
  spam_trap_score: number
  recent_abuse: boolean
  leaked: boolean
  valid: boolean
}
