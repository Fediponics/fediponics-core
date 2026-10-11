import type { AccountStatus } from '../components/scanner/types.ts'
import type { IpReputationResult, EmailReputationResult } from '../../shared/scanner-reputation-types.ts'
import type { DomainDnsResult } from '../../shared/scanner-dns-types.ts'
import type { ScannerAction } from '../../shared/scanner-action-types.ts'
import { countryFlag, countryName } from '../../shared/countryFlag.ts'
import { formatDateTime } from './formatDate.ts'

// e.g. "US" -> "🇺🇸 US (United States)"; falls back to the bare code if the name/flag lookup fails.
function formatCountry(code: string): string {
  const flag = countryFlag(code)
  const name = countryName(code)
  return [flag, code, name ? `(${name})` : ''].filter(Boolean).join(' ')
}

const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g
const IPV6_RE = /\b(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:\/\d{1,3})?\b/g

// sharedIp's reason text embeds the actual IP it matched on. That
// address shouldn't leave the product in a note pasted elsewhere, so
// blank it out here while leaving the rest of the sentence untouched.
function redactIps(reason: string): string {
  return reason.replace(IPV4_RE, '[IP redacted]').replace(IPV6_RE, '[IP redacted]')
}

const ACTION_LABEL: Record<ScannerAction, string> = {
  suspended: 'Suspend',
  frozen: 'Freeze',
  silenced: 'Silence/Limit',
  sensitized: 'Sensitive',
  unsuspended: 'Unsuspend',
  unsilenced: 'Unsilence',
  unfrozen: 'Unfreeze',
  approved: 'Approve',
  rejected: 'Reject',
}

// For the dry-run "recommended action" callout: lets an admin who hasn't turned on
// auto-actioning spot the scanner's suggestion at a glance while skimming a note field.
const ACTION_EMOJI: Record<ScannerAction, string> = {
  suspended: '🛑',
  frozen: '❄️',
  silenced: '⚠️',
  sensitized: '🙈',
  unsuspended: '✅',
  unsilenced: '✅',
  unfrozen: '✅',
  approved: '✅',
  rejected: '🚫',
}

// Mirrors ActionBadge's text so a pasted note reads the same as the UI badge it came from.
export function actionLabel(action: ScannerAction | 'none', dry?: boolean): string {
  if (action === 'none') return 'No action'
  return `${dry ? 'Would ' : ''}${ACTION_LABEL[action]}`
}

export function accountStatusLabels(status: AccountStatus | null | undefined): string[] {
  if (!status) return []
  const labels: string[] = []
  if (status.suspended) labels.push('Suspended')
  if (status.silenced) labels.push('Silenced/Limited')
  if (status.disabled) labels.push('Disabled/Frozen')
  if (!status.approved) labels.push('Pending')
  if (!status.confirmed) labels.push('Unconfirmed')
  return labels
}

function formatIpReputation(rep: IpReputationResult): string[] {
  const flags = [
    rep.bot_status && 'bot',
    rep.proxy && 'proxy',
    rep.vpn && (rep.active_vpn === false ? 'vpn (inactive)' : 'vpn'),
    rep.tor && 'tor',
    rep.recent_abuse && 'recent abuse',
  ].filter(Boolean) as string[]
  const vendor = rep.vendor === 'abuseipdb' ? 'AbuseIPDB' : 'IPQualityScore'
  const bits = [`fraud score ${rep.fraud_score}/100`, flags.length > 0 ? `flags: ${flags.join(', ')}` : 'no active flags']
  if (rep.country_code) bits.push(`country ${formatCountry(rep.country_code)}`)
  if (rep.isp) bits.push(`isp ${rep.isp}`)
  if (rep.asn != null) bits.push(`AS${rep.asn}`)
  return [`- IP reputation (${vendor}): ${bits.join(', ')}`]
}

function formatEmailReputation(rep: EmailReputationResult): string[] {
  const flags = [
    rep.honeypot && 'honeypot',
    rep.disposable && 'disposable',
    rep.recent_abuse && 'recent abuse',
    rep.leaked && 'leaked',
  ].filter(Boolean) as string[]
  const bits = [
    `fraud score ${rep.fraud_score}/100`,
    `spam trap score ${rep.spam_trap_score}/100`,
    flags.length > 0 ? `flags: ${flags.join(', ')}` : 'no active flags',
  ]
  return [`- Email reputation: ${bits.join(', ')}`]
}

function formatMx(dns: DomainDnsResult): string {
  if (!dns.hasMx || dns.records.length === 0) return `MX ${dns.hasMx ? `(${dns.records.length})` : 'none'}`
  // Lowest priority number = most preferred, so lead with the primary MX (the one an
  // admin would naturally call out) rather than whatever order the DB returned.
  const sorted = [...dns.records].sort((a, b) => a.priority - b.priority)
  const values = sorted.map((r) => (r.isDisposable ? `${r.exchange} [disposable]` : r.exchange)).join('; ')
  return `MX (${dns.records.length}): ${values}`
}

function formatDns(dns: DomainDnsResult): string[] {
  const bits = [
    formatMx(dns),
    `SPF ${dns.spf}`,
    `DMARC ${dns.dmarc}`,
  ]
  if (dns.delegatesToDisposable) bits.push('delegates to disposable provider')
  return [`- Email domain DNS (${dns.domain}): ${bits.join(', ')}`]
}

export interface ScanResultMarkdownInput {
  username: string | null
  accountId: string
  score?: number | null
  rawScore?: number | null
  reasons?: string[] | null
  ipCountry?: string | null
  action?: ScannerAction | 'none' | null
  // Whether `action` is a scanner recommendation rather than something already
  // actioned — true for a dry-run scanner (no auto-actioning) proposing a next step.
  dry?: boolean
  status?: AccountStatus | null
  timestamp?: number | null
  ipReputation?: IpReputationResult | null
  emailReputation?: EmailReputationResult | null
  dns?: DomainDnsResult | null
  extraNotes?: string[]
}

// Produces a markdown block summarizing one scanned account, meant to be pasted
// into a free-text field elsewhere (e.g. Mastodon's per-account admin note) to
// document why a moderation decision was made.
export function formatScanResultMarkdown(input: ScanResultMarkdownInput): string {
  const lines: string[] = [`**@${input.username ?? input.accountId}**`]

  // A dry-run recommendation gets its own bold, emoji-flagged line rather than
  // burying it in the meta line below, since an admin without auto-actioning turned
  // on is relying on this to know what to do by hand.
  const isRecommendation = input.dry === true && input.action != null && input.action !== 'none'
  if (isRecommendation) {
    const action = input.action as ScannerAction
    lines.push(`**recommended action: ${ACTION_EMOJI[action]} ${ACTION_LABEL[action]}**`)
  }

  const meta: string[] = []
  if (input.score != null) meta.push(`score ${input.score}`)
  if (input.rawScore != null && input.rawScore !== input.score) meta.push(`raw score ${input.rawScore}`)
  if (input.action != null && !isRecommendation) meta.push(`action: ${actionLabel(input.action)}`)
  if (input.timestamp) meta.push(`scanned ${formatDateTime(new Date(input.timestamp * 1000))}`)
  if (input.ipCountry) meta.push(`ip country ${formatCountry(input.ipCountry)}`)
  if (meta.length > 0) lines.push(meta.join(' · '))

  const labels = accountStatusLabels(input.status)
  if (labels.length > 0) lines.push(`Status: ${labels.join(', ')}`)

  if (input.extraNotes) lines.push(...input.extraNotes)

  if (input.reasons && input.reasons.length > 0) {
    lines.push('', 'Signals detected:')
    for (const reason of input.reasons) lines.push(`- ${redactIps(reason)}`)
  }

  const details: string[] = []
  if (input.ipReputation) details.push(...formatIpReputation(input.ipReputation))
  if (input.emailReputation) details.push(...formatEmailReputation(input.emailReputation))
  if (input.dns) details.push(...formatDns(input.dns))
  if (details.length > 0) lines.push('', ...details)

  return lines.join('\n')
}
