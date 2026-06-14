import { TOP_EMAIL_DOMAINS } from './scanner-constants.js'
import { checkDomainMx, checkStopForumSpam, checkGravatar, checkDomainHttps, checkTorExitNode, checkIpqsEmail, checkIpqsIp, checkAbuseIpdbIp } from './scanner-dns.js'
import { getIpqsCacheEntry, setIpqsCacheEntry } from './db/index.js'
import type { IpqsEmailResult, IpqsIpResult } from './scanner-dns.js'
import { mastodonFetch } from './scanner-mastodon.js'
import type { AdminAccount, MastodonStatus, ScoreResult, DomainDnsResult, ScoringOptions } from './scanner-types.js'
import { DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS } from '../shared/scanner-signal-configs.js'
import { scoreUsernameSignals } from './scanner-scoring-username.js'
import { scoreEmailSignals, normalizeEmail } from './scanner-scoring-email.js'
import { scoreAccountSignals } from './scanner-scoring-account.js'
import { scoreIpSignals } from './scanner-scoring-ip.js'

export type { ScoringOptions }

export async function scoreAccount(
  account: AdminAccount,
  instanceLanguage: string | null,
  instanceUrl: string,
  accessToken: string,
  timezone: string | null,
  seenIps: Map<string, number>,
  seenDisplayNames: Map<string, number>,
  options?: ScoringOptions
): Promise<ScoreResult> {
  const usernameSignalConfig = options?.usernameSignals ?? DEFAULT_USERNAME_SIGNALS
  const emailSignalConfig = options?.emailSignals ?? DEFAULT_EMAIL_SIGNALS
  const accountSignalConfig = options?.accountSignals ?? DEFAULT_ACCOUNT_SIGNALS
  const activitySignalConfig = options?.activitySignals ?? DEFAULT_ACTIVITY_SIGNALS
  const postSignalConfig = options?.postSignals ?? DEFAULT_POST_SIGNALS
  const ipSignalConfig = options?.ipSignals ?? DEFAULT_IP_SIGNALS

  // ── Kick off all async I/O concurrently ───────────────────────────────────
  const pre = options?.prefetched
  const allIps = account.ips?.length ? account.ips.map((e) => e.ip) : (account.ip ? [account.ip] : [])
  const uniqueIps = [...new Set(allIps)]

  const serviceErrors = new Set<string>()
  const onServiceError = (msg: string) => serviceErrors.add(msg)

  const postsPromise: Promise<MastodonStatus[]> = pre
    ? Promise.resolve(pre.statuses)
    : account.account.statuses_count > 0
      ? mastodonFetch(instanceUrl, accessToken, `/api/v1/accounts/${account.id}/statuses?limit=20&exclude_reblogs=true&exclude_direct=true`)
          .then((r) => r.data as MastodonStatus[]).catch(() => [])
      : Promise.resolve([])

  const firstFollowingPromise: Promise<{ acct: string } | null> = pre
    ? Promise.resolve(pre.first_following)
    : activitySignalConfig.firstFollowBskyBridgy.enabled && account.account.following_count > 0
      ? mastodonFetch(instanceUrl, accessToken, `/api/v1/accounts/${account.id}/following?limit=1&min_id=0`)
          .then((r) => { const list = r.data as Array<{ acct: string }>; return list.length > 0 ? { acct: list[0].acct } : null })
          .catch(() => null)
      : Promise.resolve(null)

  let torErrorReported = false
  const onTorError = (msg: string) => { if (!torErrorReported) { torErrorReported = true; onServiceError?.(msg) } }
  const torExitPromise: Promise<boolean> = pre
    ? Promise.resolve(pre.tor_exit)
    : ipSignalConfig.torExit.enabled && uniqueIps.length > 0
      ? Promise.all(uniqueIps.filter((ip) => !ip.includes(':')).map((ip) => checkTorExitNode(ip, onTorError))).then((rs) => rs.some(Boolean)) // dnsel.torproject.org only supports IPv4
      : Promise.resolve(false)

  const emailNorm = account.email ? normalizeEmail(account.email) : null

  let ipqsEmailApiCall = false
  let ipqsEmailPromise: Promise<IpqsEmailResult | null> = Promise.resolve(null)
  if (pre) {
    ipqsEmailPromise = Promise.resolve(pre.ipqs_email)
  } else if (options?.ipqsApiKey && emailNorm && options.ipVendor !== 'abuseipdb') {
    // AbuseIPDB has no email reputation endpoint — sending the AbuseIPDB key
    // to IPQS produces "Invalid or unauthorized key" service errors.
    const cached = getIpqsCacheEntry<IpqsEmailResult>('email', emailNorm)
    if (cached) {
      ipqsEmailPromise = Promise.resolve(cached)
    } else {
      ipqsEmailApiCall = true
      ipqsEmailPromise = checkIpqsEmail(options.ipqsApiKey, emailNorm, onServiceError)
    }
  }

  const ipCacheType = options?.ipVendor === 'abuseipdb' ? 'abuseipdb_ip' : 'ip'
  let ipqsIpApiCall = false
  let ipqsIpPromise: Promise<IpqsIpResult | null> = Promise.resolve(null)
  if (pre) {
    ipqsIpPromise = Promise.resolve(pre.ipqs_ip)
  } else if (account.ip && options?.ipqsApiKey) {
    const cached = getIpqsCacheEntry<IpqsIpResult>(ipCacheType, account.ip)
    if (cached) {
      ipqsIpPromise = Promise.resolve(cached)
    } else {
      ipqsIpApiCall = true
      if (options.ipVendor === 'abuseipdb') {
        ipqsIpPromise = checkAbuseIpdbIp(options.ipqsApiKey, account.ip, onServiceError)
      } else {
        ipqsIpPromise = checkIpqsIp(options.ipqsApiKey, account.ip, {
          username: account.username,
          email: emailNorm ?? undefined,
        }, onServiceError)
      }
    }
  }

  const emailDomain = emailNorm ? (emailNorm.split('@')[1] ?? '') : ''
  const emailDomainLower = emailDomain.toLowerCase()
  let dnsChecksPromise: Promise<[boolean, DomainDnsResult, number, boolean] | null> = Promise.resolve(null)
  if (pre) {
    if (pre.domain_mx !== null) {
      dnsChecksPromise = Promise.resolve([
        pre.domain_reachable ?? false,
        pre.domain_mx,
        pre.stop_forum_spam ?? 0,
        pre.gravatar ?? false,
      ] as [boolean, DomainDnsResult, number, boolean])
    }
  } else if (emailDomain && !TOP_EMAIL_DOMAINS.has(emailDomain)) {
    dnsChecksPromise = (Promise.all([
      // true = assume reachable; scoring fires on !domainReachable so this avoids a false positive
      emailSignalConfig.domainUnreachable.enabled ? checkDomainHttps(emailDomainLower) : Promise.resolve(true),
      checkDomainMx(emailDomainLower),
      // emailNorm is non-null here: emailDomain is derived from it, so a
      // non-empty emailDomain implies emailNorm is set.
      emailSignalConfig.stopForumSpam.enabled ? checkStopForumSpam(emailNorm!, onServiceError) : Promise.resolve(0),
      emailSignalConfig.gravatar.enabled ? checkGravatar(emailNorm!, onServiceError) : Promise.resolve(false),
    ]) as Promise<[boolean, DomainDnsResult, number, boolean]>).catch(() => null)
  }
  // ─────────────────────────────────────────────────────────────────────────

  const [posts, isTorExit, ipqsEmail, ipqsIp, dnsResult, firstFollowing] = await Promise.all([
    postsPromise,
    torExitPromise,
    ipqsEmailPromise,
    ipqsIpPromise,
    dnsChecksPromise,
    firstFollowingPromise,
  ])

  let ipqsApiCalls = 0
  let ipqsCacheHits = 0

  if (!pre) {
    if (emailNorm && options?.ipqsApiKey) {
      if (ipqsEmailApiCall) {
        // Count any attempted API call against quota — failed calls still cost.
        ipqsApiCalls++
        if (ipqsEmail) setIpqsCacheEntry('email', emailNorm, ipqsEmail, instanceUrl)
      } else if (ipqsEmail) {
        ipqsCacheHits++
      }
    }
    if (account.ip && options?.ipqsApiKey) {
      if (ipqsIpApiCall) {
        ipqsApiCalls++
        if (ipqsIp) setIpqsCacheEntry(ipCacheType, account.ip, ipqsIp, instanceUrl)
      } else if (ipqsIp) {
        ipqsCacheHits++
      }
    }
  }

  // ── Score each signal group ───────────────────────────────────────────────

  let score = 0
  const reasons: string[] = []
  const info: string[] = []

  const usResult = scoreUsernameSignals(account.username.toLowerCase(), account.username, usernameSignalConfig)
  score += usResult.score; reasons.push(...usResult.reasons)

  if (emailNorm) {
    const emResult = scoreEmailSignals({
      email: emailNorm,
      ipqsEmail,
      dnsResult,
      opts: options ?? {},
      emailSignalConfig: emailSignalConfig,
    })
    score += emResult.score; reasons.push(...emResult.reasons); info.push(...emResult.info)
  }

  const acResult = scoreAccountSignals({
    account, posts, instanceLanguage, timezone, opts: options ?? {},
    accountSignalConfig, activitySignalConfig, postSignalConfig, firstFollowing, seenDisplayNames,
  })
  score += acResult.score; reasons.push(...acResult.reasons)

  const ipResult = scoreIpSignals({ ip: account.ip, uniqueIps, isTorExit, ipqsIp, seenIps, opts: options ?? {}, ipSignalConfig, ipVendor: options?.ipVendor })
  score += ipResult.score; reasons.push(...ipResult.reasons); info.push(...ipResult.info)

  if (options?.inviteChain?.enabled && account.invited_by_account?.id) {
    if (options.inviteChain.actionedInviterIds?.has(account.invited_by_account.id)) {
      score += options.inviteChain.score
      reasons.push(`Invited by previously actioned account (@${account.invited_by_account.acct ?? account.invited_by_account.username})`)
    }
  }

  const rawScore = Math.max(0, score)
  return {
    score: Math.min(100, rawScore), raw_score: rawScore, reasons, info,
    ipqs_api_calls: ipqsApiCalls, ipqs_cache_hits: ipqsCacheHits,
    service_errors: serviceErrors.size > 0 ? [...serviceErrors] : undefined,
    ip_country_code: ipqsIp?.country_code ?? null,
    dns: dnsResult ? dnsResult[1] : null,
  }
}
