import { COMMON_TLDS, SUSPICIOUS_TLDS, TOP_EMAIL_DOMAINS, isDisposableDomain, isAltDisposableDomain, isAliasProviderDomain, isDomainInSet, matchMxProviderEntry } from './scanner-constants.js'
import { DEFAULT_EMAIL_FRAUD_BANDS } from '../shared/scanner-defaults.js'
import type { IpqsEmailResult } from './scanner-dns.js'
import type { DomainDnsResult, ScoringOptions } from './scanner-types.js'
import type { EmailSignalsConfig } from '../shared/scanner-signal-configs.js'
import type { ScoredSignal } from '../shared/scanner-action-types.js'
import type { SignalKey } from '../shared/scanner-signal-labels.js'

// Strip RFC 5321/5322 subaddress tags (e.g. user+tag@example.com → user@example.com)
// before any email checks so tagged addresses don't skew local-part heuristics
// or produce cache misses for the same underlying mailbox.
export function normalizeEmail(email: string): string {
  const atIdx = email.indexOf('@')
  if (atIdx === -1) return email
  const local = email.slice(0, atIdx)
  const domain = email.slice(atIdx + 1)
  const plusIdx = local.indexOf('+')
  return plusIdx === -1 ? email : `${local.slice(0, plusIdx)}@${domain}`
}

export function scoreEmailSignals(params: {
  email: string
  ipqsEmail: IpqsEmailResult | null
  dnsResult: [boolean, DomainDnsResult, number, boolean] | null
  opts: Pick<ScoringOptions, 'suspiciousTlds' | 'commonTlds' | 'subdomain' | 'ipqsEmail' | 'notCommonProviderDomains' | 'disposableCustomDomains' | 'mxCustomProviders' | 'domainAge'>
  emailSignalConfig: EmailSignalsConfig
}): { score: number; reasons: string[]; signals: ScoredSignal[] } {
  // Callers must pass a pre-normalized email (via normalizeEmail) so that
  // local-part heuristics, cache keys, and IPQS/SFS/Gravatar all operate on
  // the same canonical address.
  const { email, ipqsEmail, dnsResult, opts, emailSignalConfig } = params
  let score = 0
  const reasons: string[] = []
  const signals: ScoredSignal[] = []
  const sig = (key: SignalKey, s: number, detail?: string) => signals.push({ key, score: s, detail })

  const [localPart = '', domain = ''] = email.split('@')
  const domainLower = domain.toLowerCase()
  const domainLabels = domainLower.split('.')
  const tld = domainLabels[domainLabels.length - 1] ?? ''
  const tld2 = domainLabels.length >= 3 ? `${domainLabels[domainLabels.length - 2]}.${tld}` : ''

  const customDisposable = opts.disposableCustomDomains
  const isAlias = isAliasProviderDomain(domainLower)
  if (emailSignalConfig.disposableAlias.enabled && isAlias) {
    const pts = emailSignalConfig.disposableAlias.score; score += pts
    sig('disposableAlias', pts, domainLower)
    reasons.push(`Email alias/forwarding service: ${domainLower} (+${pts})`)
  } else {
    // A domain can be present on more than one of these lists at once. Only the
    // single highest-scoring match counts, so enabling multiple overlapping
    // blocklists doesn't stack points for the same domain.
    const disposableMatches: { key: SignalKey; label: string; score: number }[] = []
    if (emailSignalConfig.disposableLocal.enabled && isDisposableDomain(domainLower)) {
      disposableMatches.push({ key: 'disposableLocal', label: 'Disposable email provider (community blocklist)', score: emailSignalConfig.disposableLocal.score })
    }
    if (emailSignalConfig.disposableAlt.enabled && isAltDisposableDomain(domainLower)) {
      disposableMatches.push({ key: 'disposableAlt', label: 'Disposable email provider (alternative blocklist)', score: emailSignalConfig.disposableAlt.score })
    }
    if (emailSignalConfig.disposableCustom.enabled && customDisposable && customDisposable.size > 0 && isDomainInSet(domainLower, customDisposable)) {
      disposableMatches.push({ key: 'disposableCustom', label: 'Email domain on custom blocklist', score: emailSignalConfig.disposableCustom.score })
    }
    if (disposableMatches.length > 0) {
      const best = disposableMatches.reduce((a, b) => (b.score > a.score ? b : a))
      score += best.score
      sig(best.key, best.score, domainLower)
      const others = disposableMatches.length - 1
      const suffix = others > 0 ? ` — also on ${others} other blocklist${others > 1 ? 's' : ''}, highest score counted once` : ''
      reasons.push(`${best.label}: ${domainLower} (+${best.score})${suffix}`)
    }
  }

  if (ipqsEmail) {
    const eOpts = opts.ipqsEmail
    if (eOpts?.honeypot.enabled !== false && ipqsEmail.honeypot) {
      const pts = eOpts?.honeypot.score ?? 50; score += pts
      sig('ipqsHoneypot', pts)
      reasons.push(`Email is a honeypot/spam trap per IPQualityScore (+${pts})`)
    } else if (eOpts?.spamTrap.enabled !== false && ipqsEmail.spam_trap_score >= 75) {
      const pts = eOpts?.spamTrap.score ?? 40; score += pts
      sig('ipqsSpamTrap', pts, String(ipqsEmail.spam_trap_score))
      reasons.push(`Email has very high spam trap score per IPQualityScore (${ipqsEmail.spam_trap_score}) (+${pts})`)
    }
    if (
      eOpts?.disposable.enabled !== false && ipqsEmail.disposable && !isDisposableDomain(domainLower)
      && !isAltDisposableDomain(domainLower) && !(customDisposable && isDomainInSet(domainLower, customDisposable))
    ) {
      const pts = eOpts?.disposable.score ?? 35; score += pts
      sig('ipqsDisposable', pts, domainLower)
      reasons.push(`Email is a disposable address per IPQualityScore (+${pts})`)
    }
    if (eOpts?.fraudScore.enabled !== false) {
      const hit = (eOpts?.fraudScore.bands ?? DEFAULT_EMAIL_FRAUD_BANDS).find((b) => ipqsEmail.fraud_score >= b.threshold)
      if (hit) {
        score += hit.score
        sig('ipqsFraudScore', hit.score, String(ipqsEmail.fraud_score))
        reasons.push(`Email fraud score ≥${hit.threshold} per IPQualityScore (${ipqsEmail.fraud_score}/100) (+${hit.score})`)
      }
    }
    if (eOpts?.recentAbuse.enabled !== false && ipqsEmail.recent_abuse) {
      const pts = eOpts?.recentAbuse.score ?? 20; score += pts
      sig('ipqsRecentAbuse', pts)
      reasons.push(`Email has recent abuse history per IPQualityScore (+${pts})`)
    }
    if (eOpts?.leaked.enabled !== false && ipqsEmail.leaked) {
      const pts = eOpts?.leaked.score ?? 2; score += pts
      sig('ipqsLeaked', pts)
      reasons.push(`Email found in data breach per IPQualityScore (+${pts})`)
    }
  }

  const suspTldsOpts = opts.suspiciousTlds
  const suspTldsEnabled = suspTldsOpts?.enabled ?? true
  const suspTldsSet = suspTldsOpts?.tlds ?? SUSPICIOUS_TLDS
  const suspTldsScore = suspTldsOpts?.score ?? 30
  if (suspTldsEnabled && suspTldsSet.has(tld)) {
    const pts = suspTldsScore; score += pts
    sig('suspiciousTld', pts, `.${tld}`)
    reasons.push(`Suspicious email TLD: .${tld} (+${pts})`)
  } else {
    const commonTldsOpts = opts.commonTlds
    const commonTldsEnabled = commonTldsOpts?.enabled ?? true
    const commonTldsSet = commonTldsOpts?.tlds ?? COMMON_TLDS
    const commonTldsScore = commonTldsOpts?.score ?? 30
    const tldIsCommon = commonTldsSet.has(tld) || (tld2 !== '' && commonTldsSet.has(tld2))
    if (commonTldsEnabled && !tldIsCommon && !TOP_EMAIL_DOMAINS.has(domainLower)) {
      const pts = commonTldsScore; score += pts
      sig('uncommonTld', pts, `.${tld}`)
      reasons.push(`Uncommon email TLD: .${tld} (+${pts})`)
    }
  }

  const commonProviderSet = opts.notCommonProviderDomains ?? TOP_EMAIL_DOMAINS
  if (!commonProviderSet.has(domainLower)) {
    if (emailSignalConfig.notCommonProvider.enabled) {
      const pts = emailSignalConfig.notCommonProvider.score; score += pts
      sig('notCommonProvider', pts, domainLower)
      reasons.push(`Email domain is not a common email provider for this server: ${domainLower} (+${pts})`)
    }
    if (dnsResult) {
      const [domainReachable, { hasMx, delegatesToDisposable, records: mxRecords, spf, dmarc }, isInStopForumSpam, hasGravatar] = dnsResult
      const mxDelegatesToDisposable =
        (emailSignalConfig.disposableLocal.enabled && delegatesToDisposable)
        || (emailSignalConfig.disposableAlt.enabled && mxRecords.some((r) => isAltDisposableDomain(r.exchange) && !isAliasProviderDomain(r.exchange)))
        || (emailSignalConfig.disposableCustom.enabled && customDisposable != null && customDisposable.size > 0
          && mxRecords.some((r) => isDomainInSet(r.exchange, customDisposable)))
      if (!hasMx) {
        if (emailSignalConfig.noMx.enabled) {
          const pts = emailSignalConfig.noMx.score; score += pts
          sig('noMx', pts, domainLower)
          reasons.push(`Email domain has no MX records (cannot receive email): ${domainLower} (+${pts})`)
        }
      } else if (mxDelegatesToDisposable) {
        if (emailSignalConfig.mxDisposable.enabled) {
          const pts = emailSignalConfig.mxDisposable.score; score += pts
          sig('mxDisposable', pts, domainLower)
          reasons.push(`Email domain's MX delegates to a disposable provider: ${domainLower} (+${pts})`)
        }
      }
      const mxProviderCfg = opts.mxCustomProviders
      if (mxProviderCfg?.enabled && mxProviderCfg.entries.length > 0) {
        let bestMatch: { entry: { host: string; score: number }; exchange: string } | null = null
        for (const r of mxRecords) {
          const match = matchMxProviderEntry(r.exchange, mxProviderCfg.entries)
          if (match && (!bestMatch || match.score > bestMatch.entry.score)) bestMatch = { entry: match, exchange: r.exchange }
        }
        if (bestMatch) {
          const pts = bestMatch.entry.score; score += pts
          sig('mxCustomProvider', pts, bestMatch.entry.host)
          reasons.push(`Email domain's MX matches custom provider list entry "${bestMatch.entry.host}" (${bestMatch.exchange}) (+${pts})`)
        }
      }
      // RDAP is skipped for top email domains and some registries omit the
      // creation date, so "unknown age" must never score.
      const domainAgeCfg = opts.domainAge
      const registeredAt = dnsResult[1].rdap?.registration_date ? Date.parse(dnsResult[1].rdap.registration_date) : NaN
      if (domainAgeCfg?.enabled && Number.isFinite(registeredAt) && registeredAt <= Date.now()) {
        const ageDays = Math.floor((Date.now() - registeredAt) / 86_400_000)
        const hit = domainAgeCfg.bands.find((b) => ageDays < b.days)
        if (hit) {
          score += hit.score
          sig('domainAge', hit.score, `${ageDays}d`)
          reasons.push(`Email domain registered ${ageDays} day${ageDays === 1 ? '' : 's'} ago (under ${hit.days}d): ${domainLower} (+${hit.score})`)
        }
      }
      const sfsListed = isInStopForumSpam > 0 && (isInStopForumSpam !== 255 || emailSignalConfig.stopForumSpam.useBlacklist)
      if (emailSignalConfig.stopForumSpam.enabled && sfsListed) {
        const pts = emailSignalConfig.stopForumSpam.score; score += pts
        sig('stopForumSpam', pts)
        reasons.push(`Email found in Stop Forum Spam database (+${pts})`)
      }
      if (emailSignalConfig.gravatar.enabled && hasGravatar) {
        const pts = emailSignalConfig.gravatar.score; score -= pts
        sig('gravatar', -pts)
        reasons.push(`Email has a Gravatar (real-person signal) (-${pts})`)
      }
      if (spf === 'missing') {
        if (emailSignalConfig.spfMissing.enabled) {
          const pts = emailSignalConfig.spfMissing.score; score += pts
          sig('spfMissing', pts, domainLower)
          reasons.push(`Email domain has no SPF record: ${domainLower} (+${pts})`)
        }
      } else if (spf === 'permissive') {
        if (emailSignalConfig.spfPermissive.enabled) {
          const pts = emailSignalConfig.spfPermissive.score; score += pts
          sig('spfPermissive', pts, domainLower)
          reasons.push(`Email domain SPF allows all senders (+all / ?all): ${domainLower} (+${pts})`)
        }
      }
      if (dmarc === 'missing') {
        if (emailSignalConfig.dmarcMissing.enabled) {
          const pts = emailSignalConfig.dmarcMissing.score; score += pts
          sig('dmarcMissing', pts, domainLower)
          reasons.push(`Email domain has no DMARC policy: ${domainLower} (+${pts})`)
        }
      } else if (dmarc === 'none') {
        if (emailSignalConfig.dmarcPolicyNone.enabled) {
          const pts = emailSignalConfig.dmarcPolicyNone.score; score += pts
          sig('dmarcPolicyNone', pts, domainLower)
          reasons.push(`Email domain DMARC policy is p=none (monitoring only): ${domainLower} (+${pts})`)
        }
      }
      if (emailSignalConfig.domainUnreachable.enabled && !domainReachable) {
        const pts = emailSignalConfig.domainUnreachable.score; score += pts
        sig('domainUnreachable', pts, domainLower)
        reasons.push(`Email domain does not respond on HTTPS: ${domainLower} (+${pts})`)
      }
    }
  }

  const subdomainOpts = opts.subdomain
  const commonTldsSetSub = opts.commonTlds?.tlds ?? COMMON_TLDS
  const tldLength = (tld2 !== '' && commonTldsSetSub.has(tld2)) ? 2 : 1
  const sldIndex = Math.max(0, domainLabels.length - tldLength - 1)
  const subdomainCount = sldIndex
  // Check the registrable domain (SLD), not the leftmost label — for "mail.123example.com"
  // the digits live in "123example", not "mail".
  const sld = domainLabels[sldIndex] ?? ''
  if (emailSignalConfig.domainNumbers.enabled && /\d{2,}/.test(sld)) {
    const pts = emailSignalConfig.domainNumbers.score; score += pts
    sig('domainNumbers', pts, domainLower)
    reasons.push(`Email domain contains numbers (+${pts})`)
  }
  if ((subdomainOpts?.enabled ?? true) && subdomainCount > 0 && !TOP_EMAIL_DOMAINS.has(domainLower)) {
    const pts = subdomainCount * (subdomainOpts?.score ?? 25); score += pts
    sig('subdomain', pts, String(subdomainCount))
    reasons.push(`Email domain has ${subdomainCount} subdomain${subdomainCount > 1 ? 's' : ''} (+${pts})`)
  }

  if (emailSignalConfig.localDigits.enabled) {
    const s = emailSignalConfig.localDigits.score
    if (/\d{6,}/.test(localPart)) {
      score += s; sig('localDigits', s); reasons.push(`Email local part contains 6+ consecutive digits (+${s})`)
    } else if (/\d{4,}/.test(localPart)) {
      const pts = Math.round(s * 0.67); score += pts; sig('localDigits', pts); reasons.push(`Email local part contains 4+ consecutive digits (+${pts})`)
    } else if (/\d{2,}/.test(localPart)) {
      const pts = Math.round(s * 0.33); score += pts; sig('localDigits', pts); reasons.push(`Email local part contains consecutive digits (+${pts})`)
    }
  }

  const localLetters = localPart.replace(/[^a-z]/gi, '')
  if (emailSignalConfig.localVowelRatio.enabled && localLetters.length >= 6) {
    const localVowels = (localLetters.match(/[aeiou]/gi) ?? []).length
    if (localVowels / localLetters.length < 0.1) {
      const pts = emailSignalConfig.localVowelRatio.score; score += pts
      sig('localVowelRatio', pts)
      reasons.push(`Email local part has very few vowels (+${pts})`)
    }
  }

  return { score, reasons, signals }
}
