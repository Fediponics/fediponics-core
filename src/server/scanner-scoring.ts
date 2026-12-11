import { TOP_EMAIL_DOMAINS } from './scanner-constants.js'
import { checkDomainMx, checkStopForumSpam, checkGravatar, checkDomainHttps, checkTorExitNode, checkIpqsEmail, checkIpqsIp, checkAbuseIpdbIp } from './scanner-dns.js'
import { getIpqsCacheEntry, setIpqsCacheEntry, getSfsCacheEntry, setSfsCacheEntry } from './db/index.js'
import type { IpqsEmailResult, IpqsIpResult } from './scanner-dns.js'
import { mastodonFetch } from './scanner-mastodon.js'
import type { AdminAccount, MastodonStatus, ScoreResult, DomainDnsResult, ScoringOptions } from './scanner-types.js'
import type { ScoredSignal } from '../shared/scanner-action-types.js'
import { DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS } from '../shared/scanner-signal-configs.js'
import { scoreUsernameSignals, scoreSimilarUsernames, scoreUsernameTemplates } from './scanner-scoring-username.js'
import { scoreEmailSignals, normalizeEmail, type EmailBatch } from './scanner-scoring-email.js'
import { scoreAccountSignals, type InviteRequestBatch } from './scanner-scoring-account.js'
import { scoreIpSignals, countryLookupIps, ipBucket, type IpCountry, type SubnetBatch } from './scanner-scoring-ip.js'
import { MAX_COUNTRY_LOOKUPS_PER_RUN } from '../shared/scanner-defaults.js'

// Hashed and plain lookups can answer differently, so they're cached apart.
function sfsCacheKey(email: string, hashEmail: boolean): string {
  return hashEmail ? `md5:${email.trim().toLowerCase()}` : email
}

export type { ScoringOptions }

export async function scoreAccount(
  account: AdminAccount,
  instanceLanguage: string | null,
  instanceUrl: string,
  accessToken: string,
  timezone: string | null,
  seenIps: Map<string, number>,
  seenDisplayNames: Map<string, number>,
  options?: ScoringOptions,
  inviteBatch?: InviteRequestBatch,
  batchUsernames: readonly string[] = [],
  emailBatch?: EmailBatch,
  seenSubnets?: SubnetBatch,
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
  const emailDomain = emailNorm ? (emailNorm.split('@')[1] ?? '') : ''
  const emailDomainLower = emailDomain.toLowerCase()
  const ipCacheType = options?.ipVendor === 'abuseipdb' ? 'abuseipdb_ip' : 'ip'

  // Fetched together, not one `await` per signal, so these quick cache checks
  // don't stagger when the real network calls below get kicked off — see
  // "Kick off all async I/O concurrently" above. Each condition mirrors the
  // one guarding its own block below; a mismatch here would only cost an
  // unneeded cache read, never a wrong decision (the real condition is
  // checked again in each block).
  const [prefetchedIpqsEmail, prefetchedIpqsIp, prefetchedSfs] = await Promise.all([
    !pre && options?.ipqsApiKey && emailNorm && options.ipVendor !== 'abuseipdb'
      ? getIpqsCacheEntry<IpqsEmailResult>('email', emailNorm)
      : Promise.resolve(null),
    !pre && account.ip && options?.ipqsApiKey
      ? getIpqsCacheEntry<IpqsIpResult>(ipCacheType, account.ip)
      : Promise.resolve(null),
    !pre && emailDomain && !TOP_EMAIL_DOMAINS.has(emailDomain) && emailSignalConfig.stopForumSpam.enabled
      ? getSfsCacheEntry(sfsCacheKey(emailNorm!, emailSignalConfig.stopForumSpam.hashEmail))
      : Promise.resolve(null),
  ])

  let ipqsEmailApiCall = false
  let ipqsEmailPromise: Promise<IpqsEmailResult | null> = Promise.resolve(null)
  if (pre) {
    ipqsEmailPromise = Promise.resolve(pre.ipqs_email)
  } else if (options?.ipqsApiKey && emailNorm && options.ipVendor !== 'abuseipdb') {
    // AbuseIPDB has no email reputation endpoint — sending the AbuseIPDB key
    // to IPQS produces "Invalid or unauthorized key" service errors.
    const cached = prefetchedIpqsEmail
    if (cached) {
      ipqsEmailPromise = Promise.resolve(cached)
    } else {
      ipqsEmailApiCall = true
      ipqsEmailPromise = checkIpqsEmail(options.ipqsApiKey, emailNorm, onServiceError)
    }
  }

  let ipqsIpApiCall = false
  let ipqsIpPromise: Promise<IpqsIpResult | null> = Promise.resolve(null)
  if (pre) {
    ipqsIpPromise = Promise.resolve(pre.ipqs_ip)
  } else if (account.ip && options?.ipqsApiKey) {
    const cached = prefetchedIpqsIp
    // Rows cached before isp/domain or usage_type were added lack the key
    // entirely — treat as a miss to refresh with the full shape instead of
    // permanently starving knownVpsHost via the cache's sliding TTL.
    const missingUsageType = cached != null && !('usage_type' in cached)
    if (cached && 'isp' in cached && !missingUsageType) {
      ipqsIpPromise = Promise.resolve(cached)
    } else {
      ipqsIpApiCall = true
      if (options.ipVendor === 'abuseipdb') {
        ipqsIpPromise = checkAbuseIpdbIp(options.ipqsApiKey, account.ip, onServiceError)
      } else {
        ipqsIpPromise = checkIpqsIp(options.ipqsApiKey, account.ip, onServiceError)
      }
    }
  }

  // multipleCountries needs a country for the account's other IPs too:
  // cache-first, then one vendor call per miss (capped by countryLookupIps
  // per account and countryLookupBudget per run).
  const extraIpKey = !pre && options?.multipleCountries?.enabled ? options.ipqsApiKey : undefined
  const budget = options?.countryLookupBudget
  const extraIpsPromise = Promise.all((extraIpKey ? countryLookupIps(account.ip, account.ips) : []).map(async (extraIp) => {
    const cached = await getIpqsCacheEntry<IpqsIpResult>(ipCacheType, extraIp)
    if (cached) return { ip: extraIp, country: cached.country_code ?? null, apiCall: false }
    if (budget) {
      if (budget.remaining <= 0) {
        onServiceError(`Country lookup limit (${MAX_COUNTRY_LOOKUPS_PER_RUN} per run) reached; "IPs from multiple countries" only used cached results for later accounts`)
        return { ip: extraIp, country: null, apiCall: false, skipped: true }
      }
      budget.remaining--
    }
    const result = options?.ipVendor === 'abuseipdb'
      ? await checkAbuseIpdbIp(extraIpKey!, extraIp, onServiceError)
      : await checkIpqsIp(extraIpKey!, extraIp, onServiceError)
    if (result) await setIpqsCacheEntry(ipCacheType, extraIp, result, instanceUrl)
    return { ip: extraIp, country: result?.country_code ?? null, apiCall: true }
  }))

  // emailNorm is non-null whenever emailDomain is, since it's derived from it.
  let sfsPromise: Promise<number> = Promise.resolve(0)
  if (!pre && emailDomain && !TOP_EMAIL_DOMAINS.has(emailDomain) && emailSignalConfig.stopForumSpam.enabled) {
    const cachedSfs = prefetchedSfs
    sfsPromise = cachedSfs !== null
      ? Promise.resolve(cachedSfs)
      : checkStopForumSpam(emailNorm!, options?.sfsRegion, onServiceError, emailSignalConfig.stopForumSpam.hashEmail).then(async (frequency) => {
          if (frequency !== null) await setSfsCacheEntry(sfsCacheKey(emailNorm!, emailSignalConfig.stopForumSpam.hashEmail), frequency)
          return frequency ?? 0
        })
  }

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
      sfsPromise,
      emailSignalConfig.gravatar.enabled ? checkGravatar(emailNorm!, onServiceError) : Promise.resolve(false),
    ]) as Promise<[boolean, DomainDnsResult, number, boolean]>).catch(() => null)
  }
  // ─────────────────────────────────────────────────────────────────────────

  const [posts, isTorExit, ipqsEmail, ipqsIp, dnsResult, firstFollowing, extraIps] = await Promise.all([
    postsPromise,
    torExitPromise,
    ipqsEmailPromise,
    ipqsIpPromise,
    dnsChecksPromise,
    firstFollowingPromise,
    extraIpsPromise,
  ])

  let ipqsApiCalls = 0
  let ipqsCacheHits = 0

  if (!pre) {
    if (emailNorm && options?.ipqsApiKey) {
      if (ipqsEmailApiCall) {
        // Count any attempted API call against quota — failed calls still cost.
        ipqsApiCalls++
        if (ipqsEmail) await setIpqsCacheEntry('email', emailNorm, ipqsEmail, instanceUrl)
      } else if (ipqsEmail) {
        ipqsCacheHits++
      }
    }
    if (account.ip && options?.ipqsApiKey) {
      if (ipqsIpApiCall) {
        ipqsApiCalls++
        if (ipqsIp) await setIpqsCacheEntry(ipCacheType, account.ip, ipqsIp, instanceUrl)
      } else if (ipqsIp) {
        ipqsCacheHits++
      }
    }
  }

  for (const extra of extraIps) {
    if (extra.apiCall) ipqsApiCalls++
    else if (!('skipped' in extra)) ipqsCacheHits++
  }
  // Latest use across the IP's /64, matching how multipleIps buckets IPs
  // (countryLookupIps looks up one IP per bucket).
  const usedAtOf = (ip: string | null): number | null => {
    if (!ip) return null
    const bucket = ipBucket(ip)
    const times = (account.ips ?? []).filter((e) => ipBucket(e.ip) === bucket).map((e) => Date.parse(e.used_at)).filter((t) => !Number.isNaN(t))
    return times.length ? Math.max(...times) : null
  }
  const ipCountries: IpCountry[] = [
    { country: ipqsIp?.country_code, usedAt: usedAtOf(account.ip) },
    ...extraIps.map((e) => ({ country: e.country, usedAt: usedAtOf(e.ip) })),
  ].filter((c): c is IpCountry => !!c.country)

  // ── Score each signal group ───────────────────────────────────────────────

  let score = 0
  const reasons: string[] = []
  const signals: ScoredSignal[] = []

  const usResult = scoreUsernameSignals(account.username.toLowerCase(), account.username, usernameSignalConfig)
  score += usResult.score; reasons.push(...usResult.reasons); signals.push(...usResult.signals)
  // A missing check (caller-built options) reads as off; invalid options fall back to defaults.
  const simResult = scoreSimilarUsernames(account.username, batchUsernames, usernameSignalConfig.similarUsername)
  const tplResult = scoreUsernameTemplates(account.username, batchUsernames, usernameSignalConfig.usernameTemplate)
  // Name+digits batches (victor12345678 / victor87654321) match both, so only the higher counts.
  const batchNameResult = tplResult.score > simResult.score ? tplResult : simResult
  score += batchNameResult.score; reasons.push(...batchNameResult.reasons); signals.push(...batchNameResult.signals)

  if (emailNorm) {
    const emResult = scoreEmailSignals({
      email: emailNorm,
      ipqsEmail,
      dnsResult,
      opts: options ?? {},
      emailSignalConfig: emailSignalConfig,
      batch: emailBatch,
    })
    score += emResult.score; reasons.push(...emResult.reasons); signals.push(...emResult.signals)
  }

  const acResult = scoreAccountSignals({
    account, posts, instanceLanguage, timezone, opts: options ?? {},
    accountSignalConfig, activitySignalConfig, postSignalConfig, firstFollowing, seenDisplayNames,
    inviteBatch,
  })
  score += acResult.score; reasons.push(...acResult.reasons); signals.push(...acResult.signals)

  const ipResult = scoreIpSignals({
    ip: account.ip, uniqueIps, isTorExit, ipqsIp, seenIps, opts: options ?? {}, ipSignalConfig, ipVendor: options?.ipVendor,
    ipHistory: account.ips, ipCountries, seenSubnets, accountId: account.id,
  })
  score += ipResult.score; reasons.push(...ipResult.reasons); signals.push(...ipResult.signals)

  if (options?.inviteChain?.enabled && account.invited_by_account?.id) {
    if (options.inviteChain.actionedInviterIds?.has(account.invited_by_account.id)) {
      score += options.inviteChain.score
      signals.push({ key: 'inviteChain', score: options.inviteChain.score })
      reasons.push(`Invited by previously actioned account (@${account.invited_by_account.acct ?? account.invited_by_account.username})`)
    }
  }

  const rawScore = Math.max(0, score)
  return {
    score: Math.min(100, rawScore), raw_score: rawScore, net_score: score, reasons, signals,
    ipqs_api_calls: ipqsApiCalls, ipqs_cache_hits: ipqsCacheHits,
    service_errors: serviceErrors.size > 0 ? [...serviceErrors] : undefined,
    ip_country_code: ipqsIp?.country_code ?? null,
    dns: dnsResult ? dnsResult[1] : null,
    ip_reputation: ipqsIp ? { ...ipqsIp, vendor: options?.ipVendor === 'abuseipdb' ? 'abuseipdb' : 'ipqs' } : null,
    email_reputation: ipqsEmail ?? null,
  }
}
