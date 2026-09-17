import { useCallback, useState } from 'react'
import { countryFlag } from '../../lib/countryFlag.ts'
import { CollapsiblePanel } from './CollapsiblePanel.tsx'
import type { IpReputationResult, EmailReputationResult } from './types.ts'

function fraudScoreColor(score: number): string {
  if (score >= 80) return 'text-red-600'
  if (score >= 60) return 'text-orange-600'
  if (score >= 40) return 'text-yellow-700'
  return 'text-gray-700'
}

// A high fraud (or spam-trap) score is itself a red flag even when none of
// the individual boolean flags fired — never label that combination "clean".
const FRAUD_SCORE_CLEAN_THRESHOLD = 40

// External lookup page for a specific IP on the vendor that produced the reputation.
function vendorLookupUrl(vendor: IpReputationResult['vendor'], ip: string): string {
  const encoded = encodeURIComponent(ip)
  return vendor === 'abuseipdb'
    ? `https://www.abuseipdb.com/check/${encoded}`
    : `https://www.ipqualityscore.com/free-ip-lookup-proxy-vpn-test/lookup/${encoded}`
}

function vendorName(vendor: IpReputationResult['vendor']): string {
  return vendor === 'abuseipdb' ? 'AbuseIPDB' : 'IPQualityScore'
}

// One IP → vendor-lookup link. `label` defaults to the IP itself so the display
// text always makes clear which address the link opens.
function VendorLookupLink({ vendor, ip, label }: { vendor: IpReputationResult['vendor']; ip: string; label?: string }) {
  return (
    <a
      href={vendorLookupUrl(vendor, ip)}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      title={`Look up ${ip} on ${vendorName(vendor)}`}
      className="inline-flex items-center gap-1 text-xs text-indigo-500 hover:text-indigo-700 whitespace-nowrap"
    >
      {label ?? ip}
      <svg className="w-3 h-3 shrink-0" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M11 3a1 1 0 100 2h2.586l-6.293 6.293a1 1 0 101.414 1.414L15 6.414V9a1 1 0 102 0V4a1 1 0 00-1-1h-5z" />
        <path d="M5 5a2 2 0 00-2 2v8a2 2 0 002 2h8a2 2 0 002-2v-3a1 1 0 10-2 0v3H5V7h3a1 1 0 000-2H5z" />
      </svg>
    </a>
  )
}

// Small "?" affordance whose native tooltip carries the explanatory text.
function InfoTooltip({ text }: { text: string }) {
  return (
    <span
      title={text}
      aria-label={text}
      tabIndex={0}
      className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full border border-gray-300 text-gray-400 text-[9px] font-semibold leading-none cursor-help"
    >
      ?
    </span>
  )
}

function FlagChip({ label, active }: { label: string; active: boolean }) {
  return (
    <span className={`text-[10px] px-1.5 py-0.5 rounded-full uppercase tracking-wide ${
      active ? 'bg-red-100 text-red-700' : 'bg-gray-100 text-gray-400'
    }`}>
      {label}
    </span>
  )
}

export function IpReputationPanel({ reputation, compact, ip, ips, fetchAccountIps }: {
  reputation: IpReputationResult | null
  compact?: boolean
  // The scored/current IP, when the caller already has it (live scan, feedback, account detail).
  ip?: string | null
  // The account's IP history, when the caller already has it. May include `ip`.
  ips?: string[]
  // Lazy loader for callers whose persisted rows don't carry the raw IPs: invoked
  // once the panel is first opened, so the Mastodon lookup only runs on demand.
  fetchAccountIps?: () => Promise<{ ip: string | null; ips: string[] }>
}) {
  // Sync props win; otherwise we use whatever `fetchAccountIps` resolved to.
  const [fetched, setFetched] = useState<{ ip: string | null; ips: string[] } | null>(null)
  const [fetchStarted, setFetchStarted] = useState(false)
  const handleOpen = useCallback(() => {
    if (ip != null || (ips && ips.length > 0) || fetchStarted || !fetchAccountIps) return
    setFetchStarted(true)
    fetchAccountIps().then(setFetched).catch(() => { /* links just stay hidden */ })
  }, [ip, ips, fetchStarted, fetchAccountIps])

  const primaryIp = ip ?? fetched?.ip ?? null
  // Length-based, to match handleOpen's fetch guard: an empty `ips` array counts
  // as "no history" and falls back to the fetched result, rather than a nullish
  // check that would keep the empty array and discard what was fetched.
  const historyIps = ips && ips.length > 0 ? ips : (fetched?.ips ?? [])
  // Primary first, then history, de-duplicated (Mastodon's `ips` usually repeats the current IP).
  const lookupIps = [...new Set([primaryIp, ...historyIps].filter((v): v is string => !!v))]

  if (!reputation) return null
  // Only genuinely suspicious signals belong here: they drive the "clean" verdict
  // and render red. mobile/crawler are neutral context (the scorer even treats mobile
  // as more trustworthy), so they get their own display rows, not a red flag.
  const activeFlags = [
    reputation.bot_status && 'bot',
    reputation.proxy && 'proxy',
    reputation.vpn && (reputation.active_vpn === false ? 'vpn (inactive)' : 'vpn'),
    reputation.tor && 'tor',
    reputation.recent_abuse && 'recent abuse',
  ].filter(Boolean) as string[]
  // Whitelisting suppresses the fraud-score penalty, so a whitelisted IP can read clean
  // despite a high fraud score. But an active hard flag (proxy/vpn/tor/bot/recent abuse)
  // still means "not clean" even when whitelisted, so the panel never hides it.
  const isClean = activeFlags.length === 0
    && (reputation.is_whitelisted === true || reputation.fraud_score < FRAUD_SCORE_CLEAN_THRESHOLD)

  return (
    <CollapsiblePanel
      title={`${vendorName(reputation.vendor)} IP reputation`}
      compact={compact}
      onOpen={handleOpen}
      summary={<>
        fraud <span className={fraudScoreColor(reputation.fraud_score)}>{reputation.fraud_score}</span>
        {activeFlags.length > 0 ? ` · ${activeFlags.join(', ')}` : isClean ? ' · clean' : ''}
      </>}
    >
      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 items-center">
        <span className="text-gray-400">fraud score</span>
        <span className={`font-semibold ${fraudScoreColor(reputation.fraud_score)}`}>{reputation.fraud_score}/100</span>

        <span className="text-gray-400">flags</span>
        <span className="flex flex-wrap gap-1">
          <FlagChip label="bot" active={reputation.bot_status} />
          <FlagChip label="proxy" active={reputation.proxy} />
          <FlagChip label="vpn" active={reputation.vpn} />
          <FlagChip label="tor" active={reputation.tor} />
          <FlagChip label="recent abuse" active={reputation.recent_abuse} />
        </span>

        <span className="text-gray-400">country</span>
        <span>{reputation.country_code ? `${countryFlag(reputation.country_code)} ${reputation.country_code}` : 'unknown'}</span>

        <span className="text-gray-400">isp</span>
        <span>{reputation.isp ?? reputation.domain ?? 'unknown'}</span>

        {reputation.mobile || reputation.is_crawler ? <>
          <span className="text-gray-400">network</span>
          <span className="flex flex-wrap gap-1">
            {reputation.mobile ? <span className="text-[10px] px-1.5 py-0.5 rounded-full uppercase tracking-wide bg-gray-100 text-gray-500">mobile</span> : null}
            {reputation.is_crawler ? <span className="text-[10px] px-1.5 py-0.5 rounded-full uppercase tracking-wide bg-gray-100 text-gray-500">crawler</span> : null}
          </span>
        </> : null}

        {reputation.usage_type ? <>
          <span className="text-gray-400">usage</span>
          <span>{reputation.usage_type}</span>
        </> : null}

        {reputation.abuse_velocity ? <>
          <span className="text-gray-400">abuse velocity</span>
          <span>{reputation.abuse_velocity}</span>
        </> : null}

        {reputation.total_reports != null ? <>
          <span className="text-gray-400">reports</span>
          <span>{reputation.total_reports} from {reputation.distinct_reporters ?? '?'} users{reputation.last_reported_at ? `, last ${reputation.last_reported_at.slice(0, 10)}` : ''}</span>
        </> : null}

        {reputation.asn != null ? <>
          <span className="text-gray-400">asn</span>
          <span>AS{reputation.asn}</span>
        </> : null}

        {reputation.is_whitelisted === true ? <>
          <span className="text-gray-400">whitelisted</span>
          <span className="text-green-700">yes (penalties suppressed)</span>
        </> : null}

        {lookupIps.length > 0 ? <>
          <div className="col-span-2 h-px bg-gray-100 my-1" />
          <span className="text-gray-400 self-start pt-0.5 inline-flex items-center gap-1">
            IPs
            <InfoTooltip text="These are the IPs currently stored on the Mastodon account, fetched live as of this moment (most recent first). To limit the personally identifiable information stored on Fediponics, scan results don't record which IP was used, so we can't be sure which of these produced the reputation shown above." />
          </span>
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {lookupIps.map((lookupIp) => (
              <VendorLookupLink key={lookupIp} vendor={reputation.vendor} ip={lookupIp} />
            ))}
          </span>
        </> : null}
      </div>
    </CollapsiblePanel>
  )
}

export function EmailReputationPanel({ reputation, compact }: { reputation: EmailReputationResult | null; compact?: boolean }) {
  if (!reputation) return null
  const activeFlags = [
    reputation.honeypot && 'honeypot',
    reputation.disposable && 'disposable',
    reputation.recent_abuse && 'recent abuse',
    reputation.leaked && 'leaked',
  ].filter(Boolean) as string[]
  const isClean = activeFlags.length === 0
    && reputation.fraud_score < FRAUD_SCORE_CLEAN_THRESHOLD
    && reputation.spam_trap_score < FRAUD_SCORE_CLEAN_THRESHOLD

  return (
    <CollapsiblePanel
      title="IPQualityScore email reputation"
      compact={compact}
      summary={<>
        fraud <span className={fraudScoreColor(reputation.fraud_score)}>{reputation.fraud_score}</span>
        {activeFlags.length > 0 ? ` · ${activeFlags.join(', ')}` : isClean ? ' · clean' : ''}
      </>}
    >
      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 items-center">
        <span className="text-gray-400">fraud score</span>
        <span className={`font-semibold ${fraudScoreColor(reputation.fraud_score)}`}>{reputation.fraud_score}/100</span>

        <span className="text-gray-400">spam trap score</span>
        <span className={`font-semibold ${fraudScoreColor(reputation.spam_trap_score)}`}>{reputation.spam_trap_score}/100</span>

        <span className="text-gray-400">flags</span>
        <span className="flex flex-wrap gap-1">
          <FlagChip label="honeypot" active={reputation.honeypot} />
          <FlagChip label="disposable" active={reputation.disposable} />
          <FlagChip label="recent abuse" active={reputation.recent_abuse} />
          <FlagChip label="leaked" active={reputation.leaked} />
        </span>
      </div>
    </CollapsiblePanel>
  )
}
