import { useState } from 'react'
import { DEFAULT_COMMON_TLDS, DEFAULT_SUSPICIOUS_TLDS, DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_DOMAINS, DEFAULT_COMMERCIAL_KEYWORD_LISTS, DEFAULT_EMAIL_FRAUD_BANDS, DEFAULT_IP_FRAUD_BANDS, DEFAULT_UNCONFIRMED_EMAIL_BANDS, DEFAULT_DECORATIVE_BANDS, DEFAULT_DOMAIN_AGE_BANDS, DEFAULT_IP_COUNT_BANDS, DEFAULT_COUNTRY_COUNT_BANDS, DEFAULT_COMMON_PROVIDERS, DEFAULT_VPS_HOST_KEYWORDS, DEFAULT_ACTION_MESSAGES, COUNTRY_SCORE_MIN, COUNTRY_SCORE_MAX } from '../../../shared/scanner-defaults.ts'
import type { CommercialKeywordListConfig, CustomKeywordGroupConfig, CountryEntry, UnconfirmedEmailBand, DecorativeBand, DomainAgeBand, IpCountBand, MxProviderEntry } from '../../../shared/scanner-defaults.ts'
import { DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS } from '../../../shared/scanner-signal-configs.ts'
import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import type { ScannerConfig, IpqsEmailState, IpqsIpState } from './types.ts'

export type { IpqsEmailState, IpqsIpState }

const normalizeCountryEntries = (entries: CountryEntry[]) =>
  [...new Map(
    entries
      .filter(e => /^[A-Z]{2}$/.test(e.code) && e.score >= COUNTRY_SCORE_MIN && e.score <= COUNTRY_SCORE_MAX)
      .map(e => [e.code, e]),
  ).values()]

const normalizeMxProviderEntries = (entries: MxProviderEntry[]) =>
  [...new Map(
    entries
      .filter(e => e.host.trim().length > 0 && e.score >= 1 && e.score <= 100)
      .map(e => [e.host.toLowerCase().trim(), { ...e, host: e.host.toLowerCase().trim() }]),
  ).values()]

export function useScannerFormState() {
  const [intervalEnabled, setIntervalEnabled] = useState(true)
  const [intervalMin, setIntervalMin] = useState(5)
  const [silenceThreshold, setSilenceThreshold] = useState(70)
  const [silenceEnabled, setSilenceEnabled] = useState(true)
  const [freezeThreshold, setFreezeThreshold] = useState(80)
  const [freezeEnabled, setFreezeEnabled] = useState(true)
  const [suspendThreshold, setSuspendThreshold] = useState(90)
  const [suspendEnabled, setSuspendEnabled] = useState(false)
  const [showSuspendWarning, setShowSuspendWarning] = useState(false)
  const [rejectThreshold, setRejectThreshold] = useState(90)
  const [rejectEnabled, setRejectEnabled] = useState(false)
  const [showRejectWarning, setShowRejectWarning] = useState(false)
  const [approveThreshold, setApproveThreshold] = useState(10)
  const [approveEnabled, setApproveEnabled] = useState(false)
  const [showApproveWarning, setShowApproveWarning] = useState(false)
  const [maxAccountAgeDays, setMaxAccountAgeDays] = useState(7)
  const [timezone, setTimezone] = useState<string>('')
  const [suspiciousTldsEnabled, setSuspiciousTldsEnabled] = useState(true)
  const [suspiciousTldsScore, setSuspiciousTldsScore] = useState(30)
  const [useCustomTlds, setUseCustomTlds] = useState(false)
  const [tldListText, setTldListText] = useState(DEFAULT_SUSPICIOUS_TLDS.join(' '))
  const [useCustomCommonProviders, setUseCustomCommonProviders] = useState(false)
  const [commonProviderListText, setCommonProviderListText] = useState(DEFAULT_COMMON_PROVIDERS.join(' '))
  const [customDisposableListText, setCustomDisposableListText] = useState('')
  const [useCustomVpsHostKeywords, setUseCustomVpsHostKeywords] = useState(false)
  const [vpsHostKeywordListText, setVpsHostKeywordListText] = useState(DEFAULT_VPS_HOST_KEYWORDS.join(', '))
  // ASN blocklist has no built-in default (opt-in); empty text means "no ASNs blocked".
  const [asnBlocklistText, setAsnBlocklistText] = useState('')
  const [commonTldsEnabled, setCommonTldsEnabled] = useState(true)
  const [commonTldsScore, setCommonTldsScore] = useState(30)
  const [subdomainEnabled, setSubdomainEnabled] = useState(true)
  const [subdomainScore, setSubdomainScore] = useState(25)
  const [nightSignupEnabled, setNightSignupEnabled] = useState(true)
  const [nightSignupScore, setNightSignupScore] = useState(35)
  const [languageCheckEnabled, setLanguageCheckEnabled] = useState(true)
  const [languageCheckScore, setLanguageCheckScore] = useState(30)
  const [homoglyphMatchingEnabled, setHomoglyphMatchingEnabled] = useState(true)
  const [noAvatarEnabled, setNoAvatarEnabled] = useState(false)
  const [noAvatarScore, setNoAvatarScore] = useState(10)
  const [emptyBioEnabled, setEmptyBioEnabled] = useState(false)
  const [emptyBioScore, setEmptyBioScore] = useState(8)
  const [noHeaderEnabled, setNoHeaderEnabled] = useState(false)
  const [noHeaderScore, setNoHeaderScore] = useState(5)
  const [noPostsEnabled, setNoPostsEnabled] = useState(false)
  const [noPostsScore, setNoPostsScore] = useState(5)
  const [inviteChainEnabled, setInviteChainEnabled] = useState(true)
  const [inviteChainScore, setInviteChainScore] = useState(20)
  const [unconfirmedEmailEnabled, setUnconfirmedEmailEnabled] = useState(false)
  const [unconfirmedEmailBands, setUnconfirmedEmailBands] = useState<UnconfirmedEmailBand[]>(DEFAULT_UNCONFIRMED_EMAIL_BANDS)
  const [decorativeScriptEnabled, setDecorativeScriptEnabled] = useState(true)
  const [decorativeScriptBands, setDecorativeScriptBands] = useState<DecorativeBand[]>(DEFAULT_DECORATIVE_BANDS)
  const [domainAgeEnabled, setDomainAgeEnabled] = useState(false)
  const [domainAgeBands, setDomainAgeBands] = useState<DomainAgeBand[]>(DEFAULT_DOMAIN_AGE_BANDS)
  const [multipleIpsEnabled, setMultipleIpsEnabled] = useState(false)
  const [multipleIpsBands, setMultipleIpsBands] = useState<IpCountBand[]>(DEFAULT_IP_COUNT_BANDS)
  const [multipleCountriesEnabled, setMultipleCountriesEnabled] = useState(false)
  const [multipleCountriesBands, setMultipleCountriesBands] = useState<IpCountBand[]>(DEFAULT_COUNTRY_COUNT_BANDS)
  const [mxCustomProvidersEnabled, setMxCustomProvidersEnabled] = useState(false)
  const [mxCustomProviderEntries, setMxCustomProviderEntries] = useState<MxProviderEntry[]>([])
  const [paymentDomainsEnabled, setPaymentDomainsEnabled] = useState(true)
  const [paymentDomainsScore, setPaymentDomainsScore] = useState(20)
  const [useCustomPaymentDomains, setUseCustomPaymentDomains] = useState(false)
  const [paymentDomainListText, setPaymentDomainListText] = useState(DEFAULT_PAYMENT_DOMAINS.join(' '))
  const [commercialDomainsEnabled, setCommercialDomainsEnabled] = useState(true)
  const [commercialDomainsScore, setCommercialDomainsScore] = useState(8)
  const [useCustomCommercialDomains, setUseCustomCommercialDomains] = useState(false)
  const [commercialDomainListText, setCommercialDomainListText] = useState(DEFAULT_COMMERCIAL_DOMAINS.join(' '))
  const [useCustomCommonTlds, setUseCustomCommonTlds] = useState(false)
  const [commonTldListText, setCommonTldListText] = useState(DEFAULT_COMMON_TLDS.join(' '))
  const [keywordLists, setKeywordLists] = useState<CommercialKeywordListConfig[]>(
    DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => ({ code: l.code, label: l.label, enabled: true, score: 12, custom: null }))
  )
  const [customKeywordGroups, setCustomKeywordGroups] = useState<CustomKeywordGroupConfig[]>([])
  const [ipqsEmail, setIpqsEmail] = useState<IpqsEmailState>({
    honeypotEnabled: false, honeypotScore: 50,
    spamTrapEnabled: false, spamTrapScore: 40,
    disposableEnabled: false, disposableScore: 35,
    fraudEnabled: true, fraudBands: DEFAULT_EMAIL_FRAUD_BANDS,
    recentAbuseEnabled: false, recentAbuseScore: 20,
    leakedEnabled: false, leakedScore: 2,
  })
  const [ipqsIp, setIpqsIp] = useState<IpqsIpState>({
    botEnabled: false, botScore: 35,
    fraudEnabled: true, fraudBands: DEFAULT_IP_FRAUD_BANDS,
    proxyEnabled: false, proxyScore: 15,
    vpnEnabled: false, vpnScore: 10,
    recentAbuseEnabled: false, recentAbuseScore: 15,
    countryEnabled: false, countryEntries: [], countryDefaultScore: null,
  })
  const [usernameSignals, setUsernameSignals] = useState<UsernameSignalsConfig>(DEFAULT_USERNAME_SIGNALS)
  const [emailSignals, setEmailSignals] = useState<EmailSignalsConfig>(DEFAULT_EMAIL_SIGNALS)
  const [accountSignals, setAccountSignals] = useState<AccountSignalsConfig>(DEFAULT_ACCOUNT_SIGNALS)
  const [activitySignals, setActivitySignals] = useState<ActivitySignalsConfig>(DEFAULT_ACTIVITY_SIGNALS)
  const [postSignals, setPostSignals] = useState<PostSignalsConfig>(DEFAULT_POST_SIGNALS)
  const [ipSignals, setIpSignals] = useState<IpSignalsConfig>(DEFAULT_IP_SIGNALS)
  const [scopeError, setScopeError] = useState<string | null>(null)
  const [ephemeralTokenMode, setEphemeralTokenMode] = useState(false)
  const [ipVendor, setIpVendor] = useState<'ipqs' | 'abuseipdb'>('ipqs')
  const [ipqsEnabled, setIpqsEnabled] = useState(true)
  const [abuseipdbEnabled, setAbuseipdbEnabled] = useState(true)
  const [sfsRegion, setSfsRegion] = useState<'global' | 'eu'>('global')
  const [silenceActionMessage, setSilenceActionMessage] = useState<string>(DEFAULT_ACTION_MESSAGES.silenced)
  const [freezeActionMessage, setFreezeActionMessage] = useState<string>(DEFAULT_ACTION_MESSAGES.frozen)
  const [suspendActionMessage, setSuspendActionMessage] = useState<string>(DEFAULT_ACTION_MESSAGES.suspended)

  // Stored value of null means "use the default" — show the default in the
  // textarea so the user can edit it directly, but normalize back to null on
  // save when the text still matches the default (or is blank) so future
  // default changes still propagate.
  const normalizeMessage = (val: string, def: string): string | null => {
    const t = val.trim()
    return t === '' || t === def ? null : t
  }

  const syncForm = (data: ScannerConfig) => {
    setIntervalEnabled(data.interval_enabled)
    setIntervalMin(data.interval_minutes)
    setSilenceThreshold(data.silence_threshold)
    setSilenceEnabled(data.silence_enabled)
    setFreezeThreshold(data.freeze_threshold)
    setFreezeEnabled(data.freeze_enabled)
    setSuspendThreshold(data.suspend_threshold)
    setSuspendEnabled(data.suspend_enabled)
    setRejectThreshold(data.reject_threshold)
    setRejectEnabled(data.reject_enabled)
    setApproveThreshold(data.approve_threshold)
    setApproveEnabled(data.approve_enabled)
    setMaxAccountAgeDays(data.max_account_age_days)
    setTimezone(data.timezone ?? '')
    setSuspiciousTldsEnabled(data.misc_signals.suspiciousTlds.enabled)
    setSuspiciousTldsScore(data.misc_signals.suspiciousTlds.score)
    setUseCustomTlds(data.suspicious_tlds_custom !== null)
    setTldListText((data.suspicious_tlds_custom ?? DEFAULT_SUSPICIOUS_TLDS).join(' '))
    setUseCustomCommonProviders(data.not_common_provider_custom !== null)
    setCommonProviderListText((data.not_common_provider_custom ?? DEFAULT_COMMON_PROVIDERS).join(' '))
    setCustomDisposableListText((data.disposable_custom ?? []).join(' '))
    setUseCustomVpsHostKeywords(data.known_vps_host_keywords_custom !== null)
    setVpsHostKeywordListText((data.known_vps_host_keywords_custom ?? DEFAULT_VPS_HOST_KEYWORDS).join(', '))
    setAsnBlocklistText((data.asn_blocklist_custom ?? []).join(', '))
    setCommonTldsEnabled(data.misc_signals.commonTlds.enabled)
    setCommonTldsScore(data.misc_signals.commonTlds.score)
    setUseCustomCommonTlds(data.common_tlds_custom !== null)
    setCommonTldListText((data.common_tlds_custom ?? DEFAULT_COMMON_TLDS).join(' '))
    setSubdomainEnabled(data.misc_signals.subdomain.enabled)
    setSubdomainScore(data.misc_signals.subdomain.score)
    setNightSignupEnabled(data.misc_signals.nightSignup.enabled)
    setNightSignupScore(data.misc_signals.nightSignup.score)
    setLanguageCheckEnabled(data.misc_signals.languageCheck.enabled)
    setLanguageCheckScore(data.misc_signals.languageCheck.score)
    setHomoglyphMatchingEnabled(data.misc_signals.homoglyphMatching.enabled)
    setNoAvatarEnabled(data.misc_signals.noAvatar.enabled)
    setNoAvatarScore(data.misc_signals.noAvatar.score)
    setEmptyBioEnabled(data.misc_signals.emptyBio.enabled)
    setEmptyBioScore(data.misc_signals.emptyBio.score)
    setNoHeaderEnabled(data.misc_signals.noHeader.enabled)
    setNoHeaderScore(data.misc_signals.noHeader.score)
    setNoPostsEnabled(data.misc_signals.noPosts.enabled)
    setNoPostsScore(data.misc_signals.noPosts.score)
    setInviteChainEnabled(data.misc_signals.inviteChain.enabled)
    setInviteChainScore(data.misc_signals.inviteChain.score)
    setUnconfirmedEmailEnabled(data.misc_signals.unconfirmedEmail.enabled)
    setUnconfirmedEmailBands(data.misc_signals.unconfirmedEmail.bands)
    setDecorativeScriptEnabled(data.misc_signals.decorativeScript.enabled)
    setDecorativeScriptBands(data.misc_signals.decorativeScript.bands)
    setDomainAgeEnabled(data.misc_signals.domainAge.enabled)
    setDomainAgeBands(data.misc_signals.domainAge.bands)
    setMultipleIpsEnabled(data.misc_signals.multipleIps.enabled)
    setMultipleIpsBands(data.misc_signals.multipleIps.bands)
    setMultipleCountriesEnabled(data.misc_signals.multipleCountries.enabled)
    setMultipleCountriesBands(data.misc_signals.multipleCountries.bands)
    setMxCustomProvidersEnabled(data.misc_signals.mxCustomProviders.enabled)
    setMxCustomProviderEntries(data.misc_signals.mxCustomProviders.entries ?? [])
    setPaymentDomainsEnabled(data.misc_signals.paymentDomains.enabled)
    setPaymentDomainsScore(data.misc_signals.paymentDomains.score)
    setUseCustomPaymentDomains(data.payment_domains_custom !== null)
    setPaymentDomainListText((data.payment_domains_custom ?? DEFAULT_PAYMENT_DOMAINS).join(' '))
    setCommercialDomainsEnabled(data.misc_signals.commercialDomains.enabled)
    setCommercialDomainsScore(data.misc_signals.commercialDomains.score)
    setUseCustomCommercialDomains(data.commercial_domains_custom !== null)
    setCommercialDomainListText((data.commercial_domains_custom ?? DEFAULT_COMMERCIAL_DOMAINS).join(' '))
    setKeywordLists(
      data.commercial_keyword_lists ??
      DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => ({ code: l.code, label: l.label, enabled: true, score: 12, custom: null }))
    )
    setCustomKeywordGroups(data.custom_keyword_groups ?? [])
    setIpqsEmail({
      honeypotEnabled: data.ipqs_email_signals.honeypot.enabled, honeypotScore: data.ipqs_email_signals.honeypot.score,
      spamTrapEnabled: data.ipqs_email_signals.spamTrap.enabled, spamTrapScore: data.ipqs_email_signals.spamTrap.score,
      disposableEnabled: data.ipqs_email_signals.disposable.enabled, disposableScore: data.ipqs_email_signals.disposable.score,
      fraudEnabled: data.ipqs_email_signals.fraudScore.enabled, fraudBands: data.ipqs_email_signals.fraudScore.bands,
      recentAbuseEnabled: data.ipqs_email_signals.recentAbuse.enabled, recentAbuseScore: data.ipqs_email_signals.recentAbuse.score,
      leakedEnabled: data.ipqs_email_signals.leaked.enabled, leakedScore: data.ipqs_email_signals.leaked.score,
    })
    setIpqsIp({
      botEnabled: data.ipqs_ip_signals.bot.enabled, botScore: data.ipqs_ip_signals.bot.score,
      fraudEnabled: data.ipqs_ip_signals.fraudScore.enabled, fraudBands: data.ipqs_ip_signals.fraudScore.bands,
      proxyEnabled: data.ipqs_ip_signals.proxy.enabled, proxyScore: data.ipqs_ip_signals.proxy.score,
      vpnEnabled: data.ipqs_ip_signals.vpn.enabled, vpnScore: data.ipqs_ip_signals.vpn.score,
      recentAbuseEnabled: data.ipqs_ip_signals.recentAbuse.enabled, recentAbuseScore: data.ipqs_ip_signals.recentAbuse.score,
      countryEnabled: data.ipqs_ip_signals.country.enabled, countryEntries: data.ipqs_ip_signals.country.entries ?? [],
      countryDefaultScore: data.ipqs_ip_signals.country.defaultScore ?? null,
    })
    setUsernameSignals(data.username_signals)
    setEmailSignals(data.email_signals)
    setAccountSignals(data.account_signals)
    setActivitySignals(data.activity_signals)
    setPostSignals(data.post_signals)
    setIpSignals(data.ip_signals)
    setEphemeralTokenMode(data.ephemeral_token_mode)
    setIpVendor(data.ip_reputation_vendor)
    setIpqsEnabled(data.ipqs_enabled)
    setAbuseipdbEnabled(data.abuseipdb_enabled)
    setSfsRegion(data.sfs_region)
    setSilenceActionMessage(data.silence_action_message ?? DEFAULT_ACTION_MESSAGES.silenced)
    setFreezeActionMessage(data.freeze_action_message ?? DEFAULT_ACTION_MESSAGES.frozen)
    setSuspendActionMessage(data.suspend_action_message ?? DEFAULT_ACTION_MESSAGES.suspended)
  }

  const toggleSilence = () => {
    if (!silenceEnabled) {
      const hi = freezeEnabled ? freezeThreshold - 1 : suspendEnabled ? suspendThreshold - 1 : 100
      if (silenceThreshold > hi) setSilenceThreshold(Math.max(0, Math.round(hi / 2)))
    }
    setSilenceEnabled(!silenceEnabled)
  }

  const toggleFreeze = () => {
    if (!freezeEnabled) {
      const lo = silenceEnabled ? silenceThreshold + 1 : 0
      const hi = suspendEnabled ? suspendThreshold - 1 : 100
      if (freezeThreshold <= lo || freezeThreshold >= hi) setFreezeThreshold(Math.round((lo + hi) / 2))
    }
    setFreezeEnabled(!freezeEnabled)
  }

  const toggleSuspend = () => {
    if (!suspendEnabled) {
      setShowSuspendWarning(true)
    } else {
      setSuspendEnabled(false)
    }
  }

  const confirmEnableSuspend = () => {
    const lo = freezeEnabled ? freezeThreshold + 1 : silenceEnabled ? silenceThreshold + 1 : 0
    if (suspendThreshold <= lo) setSuspendThreshold(Math.round((lo + 100) / 2))
    setSuspendEnabled(true)
    setShowSuspendWarning(false)
  }

  const toggleReject = () => {
    if (!rejectEnabled) setShowRejectWarning(true)
    else setRejectEnabled(false)
  }

  // Approve must stay below reject; enabling either nudges its threshold clear of the other.
  const confirmEnableReject = () => {
    if (approveEnabled && rejectThreshold <= approveThreshold) setRejectThreshold(Math.min(100, approveThreshold + 1))
    setRejectEnabled(true)
    setShowRejectWarning(false)
  }

  const toggleApprove = () => {
    if (!approveEnabled) setShowApproveWarning(true)
    else setApproveEnabled(false)
  }

  const confirmEnableApprove = () => {
    if (rejectEnabled && approveThreshold >= rejectThreshold) setApproveThreshold(Math.max(0, rejectThreshold - 1))
    setApproveEnabled(true)
    setShowApproveWarning(false)
  }

  const computeIsDirty = (config: ScannerConfig | null): boolean => config !== null && (
    intervalEnabled !== config.interval_enabled ||
    intervalMin !== config.interval_minutes ||
    silenceThreshold !== config.silence_threshold ||
    silenceEnabled !== config.silence_enabled ||
    freezeThreshold !== config.freeze_threshold ||
    freezeEnabled !== config.freeze_enabled ||
    suspendThreshold !== config.suspend_threshold ||
    suspendEnabled !== config.suspend_enabled ||
    rejectThreshold !== config.reject_threshold ||
    rejectEnabled !== config.reject_enabled ||
    approveThreshold !== config.approve_threshold ||
    approveEnabled !== config.approve_enabled ||
    maxAccountAgeDays !== config.max_account_age_days ||
    timezone !== (config.timezone ?? '') ||
    suspiciousTldsEnabled !== config.misc_signals.suspiciousTlds.enabled ||
    suspiciousTldsScore !== config.misc_signals.suspiciousTlds.score ||
    useCustomTlds !== (config.suspicious_tlds_custom !== null) ||
    (useCustomTlds && tldListText !== (config.suspicious_tlds_custom ?? DEFAULT_SUSPICIOUS_TLDS).join(' ')) ||
    useCustomCommonProviders !== (config.not_common_provider_custom !== null) ||
    (useCustomCommonProviders && commonProviderListText !== (config.not_common_provider_custom ?? DEFAULT_COMMON_PROVIDERS).join(' ')) ||
    customDisposableListText !== (config.disposable_custom ?? []).join(' ') ||
    useCustomVpsHostKeywords !== (config.known_vps_host_keywords_custom !== null) ||
    (useCustomVpsHostKeywords && vpsHostKeywordListText !== (config.known_vps_host_keywords_custom ?? DEFAULT_VPS_HOST_KEYWORDS).join(', ')) ||
    asnBlocklistText !== (config.asn_blocklist_custom ?? []).join(', ') ||
    commonTldsEnabled !== config.misc_signals.commonTlds.enabled ||
    commonTldsScore !== config.misc_signals.commonTlds.score ||
    useCustomCommonTlds !== (config.common_tlds_custom !== null) ||
    (useCustomCommonTlds && commonTldListText !== (config.common_tlds_custom ?? DEFAULT_COMMON_TLDS).join(' ')) ||
    subdomainEnabled !== config.misc_signals.subdomain.enabled ||
    subdomainScore !== config.misc_signals.subdomain.score ||
    nightSignupEnabled !== config.misc_signals.nightSignup.enabled ||
    nightSignupScore !== config.misc_signals.nightSignup.score ||
    languageCheckEnabled !== config.misc_signals.languageCheck.enabled ||
    languageCheckScore !== config.misc_signals.languageCheck.score ||
    homoglyphMatchingEnabled !== config.misc_signals.homoglyphMatching.enabled ||
    noAvatarEnabled !== config.misc_signals.noAvatar.enabled ||
    noAvatarScore !== config.misc_signals.noAvatar.score ||
    emptyBioEnabled !== config.misc_signals.emptyBio.enabled ||
    emptyBioScore !== config.misc_signals.emptyBio.score ||
    noHeaderEnabled !== config.misc_signals.noHeader.enabled ||
    noHeaderScore !== config.misc_signals.noHeader.score ||
    noPostsEnabled !== config.misc_signals.noPosts.enabled ||
    noPostsScore !== config.misc_signals.noPosts.score ||
    inviteChainEnabled !== config.misc_signals.inviteChain.enabled ||
    inviteChainScore !== config.misc_signals.inviteChain.score ||
    unconfirmedEmailEnabled !== config.misc_signals.unconfirmedEmail.enabled ||
    JSON.stringify(unconfirmedEmailBands) !== JSON.stringify(config.misc_signals.unconfirmedEmail.bands) ||
    decorativeScriptEnabled !== config.misc_signals.decorativeScript.enabled ||
    JSON.stringify(decorativeScriptBands) !== JSON.stringify(config.misc_signals.decorativeScript.bands) ||
    domainAgeEnabled !== config.misc_signals.domainAge.enabled ||
    JSON.stringify(domainAgeBands) !== JSON.stringify(config.misc_signals.domainAge.bands) ||
    multipleIpsEnabled !== config.misc_signals.multipleIps.enabled ||
    JSON.stringify(multipleIpsBands) !== JSON.stringify(config.misc_signals.multipleIps.bands) ||
    multipleCountriesEnabled !== config.misc_signals.multipleCountries.enabled ||
    JSON.stringify(multipleCountriesBands) !== JSON.stringify(config.misc_signals.multipleCountries.bands) ||
    mxCustomProvidersEnabled !== config.misc_signals.mxCustomProviders.enabled ||
    JSON.stringify(normalizeMxProviderEntries(mxCustomProviderEntries)) !== JSON.stringify(config.misc_signals.mxCustomProviders.entries ?? []) ||
    paymentDomainsEnabled !== config.misc_signals.paymentDomains.enabled ||
    paymentDomainsScore !== config.misc_signals.paymentDomains.score ||
    useCustomPaymentDomains !== (config.payment_domains_custom !== null) ||
    (useCustomPaymentDomains && paymentDomainListText !== (config.payment_domains_custom ?? DEFAULT_PAYMENT_DOMAINS).join(' ')) ||
    commercialDomainsEnabled !== config.misc_signals.commercialDomains.enabled ||
    commercialDomainsScore !== config.misc_signals.commercialDomains.score ||
    useCustomCommercialDomains !== (config.commercial_domains_custom !== null) ||
    (useCustomCommercialDomains && commercialDomainListText !== (config.commercial_domains_custom ?? DEFAULT_COMMERCIAL_DOMAINS).join(' ')) ||
    JSON.stringify(keywordLists) !== JSON.stringify(
      config.commercial_keyword_lists ??
      DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => ({ code: l.code, label: l.label, enabled: true, score: 12, custom: null }))
    ) ||
    JSON.stringify(customKeywordGroups) !== JSON.stringify(config.custom_keyword_groups ?? []) ||
    JSON.stringify(ipqsEmail) !== JSON.stringify({
      honeypotEnabled: config.ipqs_email_signals.honeypot.enabled, honeypotScore: config.ipqs_email_signals.honeypot.score,
      spamTrapEnabled: config.ipqs_email_signals.spamTrap.enabled, spamTrapScore: config.ipqs_email_signals.spamTrap.score,
      disposableEnabled: config.ipqs_email_signals.disposable.enabled, disposableScore: config.ipqs_email_signals.disposable.score,
      fraudEnabled: config.ipqs_email_signals.fraudScore.enabled, fraudBands: config.ipqs_email_signals.fraudScore.bands,
      recentAbuseEnabled: config.ipqs_email_signals.recentAbuse.enabled, recentAbuseScore: config.ipqs_email_signals.recentAbuse.score,
      leakedEnabled: config.ipqs_email_signals.leaked.enabled, leakedScore: config.ipqs_email_signals.leaked.score,
    } satisfies IpqsEmailState) ||
    JSON.stringify({ ...ipqsIp, countryEntries: normalizeCountryEntries(ipqsIp.countryEntries) }) !== JSON.stringify({
      botEnabled: config.ipqs_ip_signals.bot.enabled, botScore: config.ipqs_ip_signals.bot.score,
      fraudEnabled: config.ipqs_ip_signals.fraudScore.enabled, fraudBands: config.ipqs_ip_signals.fraudScore.bands,
      proxyEnabled: config.ipqs_ip_signals.proxy.enabled, proxyScore: config.ipqs_ip_signals.proxy.score,
      vpnEnabled: config.ipqs_ip_signals.vpn.enabled, vpnScore: config.ipqs_ip_signals.vpn.score,
      recentAbuseEnabled: config.ipqs_ip_signals.recentAbuse.enabled, recentAbuseScore: config.ipqs_ip_signals.recentAbuse.score,
      countryEnabled: config.ipqs_ip_signals.country.enabled, countryEntries: config.ipqs_ip_signals.country.entries ?? [],
      countryDefaultScore: config.ipqs_ip_signals.country.defaultScore ?? null,
    } satisfies IpqsIpState) ||
    JSON.stringify(usernameSignals) !== JSON.stringify(config.username_signals) ||
    JSON.stringify(emailSignals) !== JSON.stringify(config.email_signals) ||
    JSON.stringify(accountSignals) !== JSON.stringify(config.account_signals) ||
    JSON.stringify(activitySignals) !== JSON.stringify(config.activity_signals) ||
    JSON.stringify(postSignals) !== JSON.stringify(config.post_signals) ||
    JSON.stringify(ipSignals) !== JSON.stringify(config.ip_signals) ||
    ephemeralTokenMode !== config.ephemeral_token_mode ||
    ipVendor !== config.ip_reputation_vendor ||
    ipqsEnabled !== config.ipqs_enabled ||
    abuseipdbEnabled !== config.abuseipdb_enabled ||
    sfsRegion !== config.sfs_region ||
    normalizeMessage(silenceActionMessage, DEFAULT_ACTION_MESSAGES.silenced) !== config.silence_action_message ||
    normalizeMessage(freezeActionMessage, DEFAULT_ACTION_MESSAGES.frozen) !== config.freeze_action_message ||
    normalizeMessage(suspendActionMessage, DEFAULT_ACTION_MESSAGES.suspended) !== config.suspend_action_message
  )

  const _disposableDomains = customDisposableListText.split(/[\s,]+/).map((d) => d.toLowerCase().trim()).filter(Boolean)
  const buildPayload = () => ({
    interval_enabled: intervalEnabled,
    interval_minutes: intervalMin,
    silence_threshold: silenceThreshold, silence_enabled: silenceEnabled,
    freeze_threshold: freezeThreshold, freeze_enabled: freezeEnabled,
    suspend_threshold: suspendThreshold, suspend_enabled: suspendEnabled,
    reject_threshold: rejectThreshold, reject_enabled: rejectEnabled,
    approve_threshold: approveThreshold, approve_enabled: approveEnabled,
    max_account_age_days: maxAccountAgeDays,
    timezone: timezone || null,
    suspicious_tlds_custom: useCustomTlds
      ? tldListText.split(/[\s,]+/).map((t) => t.toLowerCase().trim()).filter(Boolean)
      : null,
    not_common_provider_custom: useCustomCommonProviders
      ? commonProviderListText.split(/[\s,]+/).map((d) => d.toLowerCase().trim()).filter(Boolean)
      : null,
    disposable_custom: _disposableDomains.length > 0 ? _disposableDomains : null,
    known_vps_host_keywords_custom: useCustomVpsHostKeywords
      ? vpsHostKeywordListText.split(/[,\n]+/).map((k) => k.trim()).filter(Boolean)
      : null,
    asn_blocklist_custom: (() => {
      const asns = asnBlocklistText.split(/[,\n]+/).map((a) => a.trim().replace(/^as/i, '').trim()).filter(Boolean)
      return asns.length > 0 ? asns : null
    })(),
    common_tlds_custom: useCustomCommonTlds
      ? commonTldListText.split(/[\s,]+/).map((t) => t.toLowerCase().trim()).filter(Boolean)
      : null,
    payment_domains_custom: useCustomPaymentDomains
      ? paymentDomainListText.split(/[\s,]+/).map((d) => d.toLowerCase().trim()).filter(Boolean)
      : null,
    commercial_domains_custom: useCustomCommercialDomains
      ? commercialDomainListText.split(/[\s,]+/).map((d) => d.toLowerCase().trim()).filter(Boolean)
      : null,
    commercial_keyword_lists: keywordLists,
    custom_keyword_groups: customKeywordGroups,
    misc_signals: {
      suspiciousTlds: { enabled: suspiciousTldsEnabled, score: suspiciousTldsScore },
      commonTlds: { enabled: commonTldsEnabled, score: commonTldsScore },
      subdomain: { enabled: subdomainEnabled, score: subdomainScore },
      nightSignup: { enabled: nightSignupEnabled, score: nightSignupScore },
      languageCheck: { enabled: languageCheckEnabled, score: languageCheckScore },
      homoglyphMatching: { enabled: homoglyphMatchingEnabled },
      noAvatar: { enabled: noAvatarEnabled, score: noAvatarScore },
      emptyBio: { enabled: emptyBioEnabled, score: emptyBioScore },
      noHeader: { enabled: noHeaderEnabled, score: noHeaderScore },
      noPosts: { enabled: noPostsEnabled, score: noPostsScore },
      paymentDomains: { enabled: paymentDomainsEnabled, score: paymentDomainsScore },
      commercialDomains: { enabled: commercialDomainsEnabled, score: commercialDomainsScore },
      inviteChain: { enabled: inviteChainEnabled, score: inviteChainScore },
      unconfirmedEmail: { enabled: unconfirmedEmailEnabled, bands: unconfirmedEmailBands },
      decorativeScript: { enabled: decorativeScriptEnabled, bands: decorativeScriptBands },
      domainAge: { enabled: domainAgeEnabled, bands: domainAgeBands },
      multipleIps: { enabled: multipleIpsEnabled, bands: multipleIpsBands },
      multipleCountries: { enabled: multipleCountriesEnabled, bands: multipleCountriesBands },
      mxCustomProviders: { enabled: mxCustomProvidersEnabled, entries: normalizeMxProviderEntries(mxCustomProviderEntries) },
    },
    ipqs_email_signals: {
      honeypot: { enabled: ipqsEmail.honeypotEnabled, score: ipqsEmail.honeypotScore },
      spamTrap: { enabled: ipqsEmail.spamTrapEnabled, score: ipqsEmail.spamTrapScore },
      disposable: { enabled: ipqsEmail.disposableEnabled, score: ipqsEmail.disposableScore },
      fraudScore: { enabled: ipqsEmail.fraudEnabled, bands: ipqsEmail.fraudBands },
      recentAbuse: { enabled: ipqsEmail.recentAbuseEnabled, score: ipqsEmail.recentAbuseScore },
      leaked: { enabled: ipqsEmail.leakedEnabled, score: ipqsEmail.leakedScore },
    },
    ipqs_ip_signals: {
      bot: { enabled: ipqsIp.botEnabled, score: ipqsIp.botScore },
      fraudScore: { enabled: ipqsIp.fraudEnabled, bands: ipqsIp.fraudBands },
      proxy: { enabled: ipqsIp.proxyEnabled, score: ipqsIp.proxyScore },
      vpn: { enabled: ipqsIp.vpnEnabled, score: ipqsIp.vpnScore },
      recentAbuse: { enabled: ipqsIp.recentAbuseEnabled, score: ipqsIp.recentAbuseScore },
      country: { enabled: ipqsIp.countryEnabled, entries: normalizeCountryEntries(ipqsIp.countryEntries), defaultScore: ipqsIp.countryDefaultScore },
    },
    username_signals: usernameSignals,
    email_signals: emailSignals,
    account_signals: accountSignals,
    activity_signals: activitySignals,
    post_signals: postSignals,
    ip_signals: ipSignals,
    ephemeral_token_mode: ephemeralTokenMode,
    ip_reputation_vendor: ipVendor,
    ipqs_enabled: ipqsEnabled,
    abuseipdb_enabled: abuseipdbEnabled,
    sfs_region: sfsRegion,
    silence_action_message: normalizeMessage(silenceActionMessage, DEFAULT_ACTION_MESSAGES.silenced),
    freeze_action_message: normalizeMessage(freezeActionMessage, DEFAULT_ACTION_MESSAGES.frozen),
    suspend_action_message: normalizeMessage(suspendActionMessage, DEFAULT_ACTION_MESSAGES.suspended),
  })

  return {
    // scheduling / thresholds
    intervalEnabled, setIntervalEnabled,
    intervalMin, setIntervalMin,
    silenceThreshold, setSilenceThreshold,
    silenceEnabled, setSilenceEnabled,
    freezeThreshold, setFreezeThreshold,
    freezeEnabled, setFreezeEnabled,
    suspendThreshold, setSuspendThreshold,
    suspendEnabled, setSuspendEnabled,
    showSuspendWarning, setShowSuspendWarning,
    rejectThreshold, setRejectThreshold,
    rejectEnabled, setRejectEnabled,
    showRejectWarning, setShowRejectWarning,
    approveThreshold, setApproveThreshold,
    approveEnabled, setApproveEnabled,
    showApproveWarning, setShowApproveWarning,
    maxAccountAgeDays, setMaxAccountAgeDays,
    timezone, setTimezone,
    // tld / domain / keyword settings
    suspiciousTldsEnabled, setSuspiciousTldsEnabled,
    suspiciousTldsScore, setSuspiciousTldsScore,
    useCustomTlds, setUseCustomTlds,
    tldListText, setTldListText,
    useCustomCommonProviders, setUseCustomCommonProviders,
    commonProviderListText, setCommonProviderListText,
    customDisposableListText, setCustomDisposableListText,
    useCustomVpsHostKeywords, setUseCustomVpsHostKeywords,
    vpsHostKeywordListText, setVpsHostKeywordListText,
    asnBlocklistText, setAsnBlocklistText,
    commonTldsEnabled, setCommonTldsEnabled,
    commonTldsScore, setCommonTldsScore,
    useCustomCommonTlds, setUseCustomCommonTlds,
    commonTldListText, setCommonTldListText,
    subdomainEnabled, setSubdomainEnabled,
    subdomainScore, setSubdomainScore,
    nightSignupEnabled, setNightSignupEnabled,
    nightSignupScore, setNightSignupScore,
    languageCheckEnabled, setLanguageCheckEnabled,
    languageCheckScore, setLanguageCheckScore,
    homoglyphMatchingEnabled, setHomoglyphMatchingEnabled,
    noAvatarEnabled, setNoAvatarEnabled,
    noAvatarScore, setNoAvatarScore,
    emptyBioEnabled, setEmptyBioEnabled,
    emptyBioScore, setEmptyBioScore,
    noHeaderEnabled, setNoHeaderEnabled,
    noHeaderScore, setNoHeaderScore,
    noPostsEnabled, setNoPostsEnabled,
    noPostsScore, setNoPostsScore,
    inviteChainEnabled, setInviteChainEnabled,
    inviteChainScore, setInviteChainScore,
    unconfirmedEmailEnabled, setUnconfirmedEmailEnabled,
    unconfirmedEmailBands, setUnconfirmedEmailBands,
    decorativeScriptEnabled, setDecorativeScriptEnabled,
    decorativeScriptBands, setDecorativeScriptBands,
    domainAgeEnabled, setDomainAgeEnabled,
    domainAgeBands, setDomainAgeBands,
    multipleIpsEnabled, setMultipleIpsEnabled,
    multipleIpsBands, setMultipleIpsBands,
    multipleCountriesEnabled, setMultipleCountriesEnabled,
    multipleCountriesBands, setMultipleCountriesBands,
    mxCustomProvidersEnabled, setMxCustomProvidersEnabled,
    mxCustomProviderEntries, setMxCustomProviderEntries,
    paymentDomainsEnabled, setPaymentDomainsEnabled,
    paymentDomainsScore, setPaymentDomainsScore,
    useCustomPaymentDomains, setUseCustomPaymentDomains,
    paymentDomainListText, setPaymentDomainListText,
    commercialDomainsEnabled, setCommercialDomainsEnabled,
    commercialDomainsScore, setCommercialDomainsScore,
    useCustomCommercialDomains, setUseCustomCommercialDomains,
    commercialDomainListText, setCommercialDomainListText,
    keywordLists, setKeywordLists,
    customKeywordGroups, setCustomKeywordGroups,
    // ipqs scoring
    ipqsEmail, setIpqsEmail,
    ipqsIp, setIpqsIp,
    // signal configs
    usernameSignals, setUsernameSignals,
    emailSignals, setEmailSignals,
    accountSignals, setAccountSignals,
    activitySignals, setActivitySignals,
    postSignals, setPostSignals,
    ipSignals, setIpSignals,
    scopeError, setScopeError,
    // token storage
    ephemeralTokenMode, setEphemeralTokenMode,
    // ip reputation vendor + per-vendor enabled
    ipVendor, setIpVendor,
    ipqsEnabled, setIpqsEnabled,
    abuseipdbEnabled, setAbuseipdbEnabled,
    sfsRegion, setSfsRegion,
    // action messages
    silenceActionMessage, setSilenceActionMessage,
    freezeActionMessage, setFreezeActionMessage,
    suspendActionMessage, setSuspendActionMessage,
    // helpers
    syncForm,
    toggleSilence,
    toggleFreeze,
    toggleSuspend,
    confirmEnableSuspend,
    toggleReject,
    confirmEnableReject,
    toggleApprove,
    confirmEnableApprove,
    computeIsDirty,
    buildPayload,
  }
}
