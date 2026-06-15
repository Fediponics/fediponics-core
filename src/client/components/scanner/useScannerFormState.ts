import { useState } from 'react'
import { DEFAULT_COMMON_TLDS, DEFAULT_SUSPICIOUS_TLDS, DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_DOMAINS, DEFAULT_COMMERCIAL_KEYWORD_LISTS, DEFAULT_EMAIL_FRAUD_BANDS, DEFAULT_IP_FRAUD_BANDS, DEFAULT_COMMON_PROVIDERS, DEFAULT_ACTION_MESSAGES } from '../../../shared/scanner-defaults.ts'
import type { CommercialKeywordListConfig, CustomKeywordGroupConfig, CountryEntry } from '../../../shared/scanner-defaults.ts'
import { DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS } from '../../../shared/scanner-signal-configs.ts'
import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import type { ScannerConfig, IpqsEmailState, IpqsIpState } from './types.ts'

export type { IpqsEmailState, IpqsIpState }

const normalizeCountryEntries = (entries: CountryEntry[]) =>
  [...new Map(
    entries
      .filter(e => /^[A-Z]{2}$/.test(e.code) && e.score >= 1 && e.score <= 100)
      .map(e => [e.code, e]),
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
  const [maxAccountAgeDays, setMaxAccountAgeDays] = useState(7)
  const [timezone, setTimezone] = useState<string>('')
  const [suspiciousTldsEnabled, setSuspiciousTldsEnabled] = useState(true)
  const [suspiciousTldsScore, setSuspiciousTldsScore] = useState(30)
  const [useCustomTlds, setUseCustomTlds] = useState(false)
  const [tldListText, setTldListText] = useState(DEFAULT_SUSPICIOUS_TLDS.join(' '))
  const [useCustomCommonProviders, setUseCustomCommonProviders] = useState(false)
  const [commonProviderListText, setCommonProviderListText] = useState(DEFAULT_COMMON_PROVIDERS.join(' '))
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
    countryEnabled: false, countryEntries: [],
  })
  const [usernameSignals, setUsernameSignals] = useState<UsernameSignalsConfig>(DEFAULT_USERNAME_SIGNALS)
  const [emailSignals, setEmailSignals] = useState<EmailSignalsConfig>(DEFAULT_EMAIL_SIGNALS)
  const [accountSignals, setAccountSignals] = useState<AccountSignalsConfig>(DEFAULT_ACCOUNT_SIGNALS)
  const [activitySignals, setActivitySignals] = useState<ActivitySignalsConfig>(DEFAULT_ACTIVITY_SIGNALS)
  const [postSignals, setPostSignals] = useState<PostSignalsConfig>(DEFAULT_POST_SIGNALS)
  const [ipSignals, setIpSignals] = useState<IpSignalsConfig>(DEFAULT_IP_SIGNALS)
  const [welcomePostEnabled, setWelcomePostEnabled] = useState(false)
  const [welcomePostTemplate, setWelcomePostTemplate] = useState('')
  const [welcomePostVisibility, setWelcomePostVisibility] = useState<'public' | 'unlisted' | 'private' | 'direct'>('unlisted')
  const [welcomePostMinSeconds, setWelcomePostMinSeconds] = useState(10)
  const [welcomePostTooFastReplyEnabled, setWelcomePostTooFastReplyEnabled] = useState(false)
  const [welcomePostTooFastReplyScore, setWelcomePostTooFastReplyScore] = useState(20)
  const [welcomePostTooFastFavEnabled, setWelcomePostTooFastFavEnabled] = useState(false)
  const [welcomePostTooFastFavScore, setWelcomePostTooFastFavScore] = useState(15)
  const [welcomePostTooFastBoostEnabled, setWelcomePostTooFastBoostEnabled] = useState(false)
  const [welcomePostTooFastBoostScore, setWelcomePostTooFastBoostScore] = useState(15)
  const [welcomePostScopeError, setWelcomePostScopeError] = useState<string | null>(null)
  const [ephemeralTokenMode, setEphemeralTokenMode] = useState(false)
  const [ipVendor, setIpVendor] = useState<'ipqs' | 'abuseipdb'>('ipqs')
  const [ipqsEnabled, setIpqsEnabled] = useState(true)
  const [abuseipdbEnabled, setAbuseipdbEnabled] = useState(true)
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
    setMaxAccountAgeDays(data.max_account_age_days)
    setTimezone(data.timezone ?? '')
    setSuspiciousTldsEnabled(data.suspicious_tlds_enabled)
    setSuspiciousTldsScore(data.suspicious_tlds_score)
    setUseCustomTlds(data.suspicious_tlds_custom !== null)
    setTldListText((data.suspicious_tlds_custom ?? DEFAULT_SUSPICIOUS_TLDS).join(' '))
    setUseCustomCommonProviders(data.not_common_provider_custom !== null)
    setCommonProviderListText((data.not_common_provider_custom ?? DEFAULT_COMMON_PROVIDERS).join(' '))
    setCommonTldsEnabled(data.common_tlds_enabled)
    setCommonTldsScore(data.common_tlds_score)
    setUseCustomCommonTlds(data.common_tlds_custom !== null)
    setCommonTldListText((data.common_tlds_custom ?? DEFAULT_COMMON_TLDS).join(' '))
    setSubdomainEnabled(data.subdomain_enabled)
    setSubdomainScore(data.subdomain_score)
    setNightSignupEnabled(data.night_signup_enabled)
    setNightSignupScore(data.night_signup_score)
    setLanguageCheckEnabled(data.language_check_enabled)
    setLanguageCheckScore(data.language_check_score)
    setHomoglyphMatchingEnabled(data.homoglyph_matching_enabled)
    setNoAvatarEnabled(data.no_avatar_enabled)
    setNoAvatarScore(data.no_avatar_score)
    setEmptyBioEnabled(data.empty_bio_enabled)
    setEmptyBioScore(data.empty_bio_score)
    setNoHeaderEnabled(data.no_header_enabled)
    setNoHeaderScore(data.no_header_score)
    setNoPostsEnabled(data.no_posts_enabled)
    setNoPostsScore(data.no_posts_score)
    setInviteChainEnabled(data.invite_chain_enabled)
    setInviteChainScore(data.invite_chain_score)
    setPaymentDomainsEnabled(data.payment_domains_enabled)
    setPaymentDomainsScore(data.payment_domains_score)
    setUseCustomPaymentDomains(data.payment_domains_custom !== null)
    setPaymentDomainListText((data.payment_domains_custom ?? DEFAULT_PAYMENT_DOMAINS).join(' '))
    setCommercialDomainsEnabled(data.commercial_domains_enabled)
    setCommercialDomainsScore(data.commercial_domains_score)
    setUseCustomCommercialDomains(data.commercial_domains_custom !== null)
    setCommercialDomainListText((data.commercial_domains_custom ?? DEFAULT_COMMERCIAL_DOMAINS).join(' '))
    setKeywordLists(
      data.commercial_keyword_lists ??
      DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => ({ code: l.code, label: l.label, enabled: true, score: 12, custom: null }))
    )
    setCustomKeywordGroups(data.custom_keyword_groups ?? [])
    setIpqsEmail({
      honeypotEnabled: data.ipqs_email_honeypot_enabled, honeypotScore: data.ipqs_email_honeypot_score,
      spamTrapEnabled: data.ipqs_email_spam_trap_enabled, spamTrapScore: data.ipqs_email_spam_trap_score,
      disposableEnabled: data.ipqs_email_disposable_enabled, disposableScore: data.ipqs_email_disposable_score,
      fraudEnabled: data.ipqs_email_fraud_enabled, fraudBands: data.ipqs_email_fraud_bands,
      recentAbuseEnabled: data.ipqs_email_recent_abuse_enabled, recentAbuseScore: data.ipqs_email_recent_abuse_score,
      leakedEnabled: data.ipqs_email_leaked_enabled, leakedScore: data.ipqs_email_leaked_score,
    })
    setIpqsIp({
      botEnabled: data.ipqs_ip_bot_enabled, botScore: data.ipqs_ip_bot_score,
      fraudEnabled: data.ipqs_ip_fraud_enabled, fraudBands: data.ipqs_ip_fraud_bands,
      proxyEnabled: data.ipqs_ip_proxy_enabled, proxyScore: data.ipqs_ip_proxy_score,
      vpnEnabled: data.ipqs_ip_vpn_enabled, vpnScore: data.ipqs_ip_vpn_score,
      recentAbuseEnabled: data.ipqs_ip_recent_abuse_enabled, recentAbuseScore: data.ipqs_ip_recent_abuse_score,
      countryEnabled: data.ipqs_ip_country_enabled, countryEntries: data.ipqs_ip_country_entries ?? [],
    })
    setUsernameSignals(data.username_signals)
    setEmailSignals(data.email_signals)
    setAccountSignals(data.account_signals)
    setActivitySignals(data.activity_signals)
    setPostSignals(data.post_signals)
    setIpSignals(data.ip_signals)
    setWelcomePostEnabled(data.welcome_post_enabled)
    setWelcomePostTemplate(data.welcome_post_template ?? '')
    setWelcomePostVisibility(data.welcome_post_visibility)
    setWelcomePostMinSeconds(data.welcome_post_min_interaction_seconds)
    setWelcomePostTooFastReplyEnabled(data.welcome_post_too_fast_reply_enabled)
    setWelcomePostTooFastReplyScore(data.welcome_post_too_fast_reply_score)
    setWelcomePostTooFastFavEnabled(data.welcome_post_too_fast_fav_enabled)
    setWelcomePostTooFastFavScore(data.welcome_post_too_fast_fav_score)
    setWelcomePostTooFastBoostEnabled(data.welcome_post_too_fast_boost_enabled)
    setWelcomePostTooFastBoostScore(data.welcome_post_too_fast_boost_score)
    setEphemeralTokenMode(data.ephemeral_token_mode)
    setIpVendor(data.ip_reputation_vendor)
    setIpqsEnabled(data.ipqs_enabled)
    setAbuseipdbEnabled(data.abuseipdb_enabled)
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

  const computeIsDirty = (config: ScannerConfig | null): boolean => config !== null && (
    intervalEnabled !== config.interval_enabled ||
    intervalMin !== config.interval_minutes ||
    silenceThreshold !== config.silence_threshold ||
    silenceEnabled !== config.silence_enabled ||
    freezeThreshold !== config.freeze_threshold ||
    freezeEnabled !== config.freeze_enabled ||
    suspendThreshold !== config.suspend_threshold ||
    suspendEnabled !== config.suspend_enabled ||
    maxAccountAgeDays !== config.max_account_age_days ||
    timezone !== (config.timezone ?? '') ||
    suspiciousTldsEnabled !== config.suspicious_tlds_enabled ||
    suspiciousTldsScore !== config.suspicious_tlds_score ||
    useCustomTlds !== (config.suspicious_tlds_custom !== null) ||
    (useCustomTlds && tldListText !== (config.suspicious_tlds_custom ?? DEFAULT_SUSPICIOUS_TLDS).join(' ')) ||
    useCustomCommonProviders !== (config.not_common_provider_custom !== null) ||
    (useCustomCommonProviders && commonProviderListText !== (config.not_common_provider_custom ?? DEFAULT_COMMON_PROVIDERS).join(' ')) ||
    commonTldsEnabled !== config.common_tlds_enabled ||
    commonTldsScore !== config.common_tlds_score ||
    useCustomCommonTlds !== (config.common_tlds_custom !== null) ||
    (useCustomCommonTlds && commonTldListText !== (config.common_tlds_custom ?? DEFAULT_COMMON_TLDS).join(' ')) ||
    subdomainEnabled !== config.subdomain_enabled ||
    subdomainScore !== config.subdomain_score ||
    nightSignupEnabled !== config.night_signup_enabled ||
    nightSignupScore !== config.night_signup_score ||
    languageCheckEnabled !== config.language_check_enabled ||
    languageCheckScore !== config.language_check_score ||
    homoglyphMatchingEnabled !== config.homoglyph_matching_enabled ||
    noAvatarEnabled !== config.no_avatar_enabled ||
    noAvatarScore !== config.no_avatar_score ||
    emptyBioEnabled !== config.empty_bio_enabled ||
    emptyBioScore !== config.empty_bio_score ||
    noHeaderEnabled !== config.no_header_enabled ||
    noHeaderScore !== config.no_header_score ||
    noPostsEnabled !== config.no_posts_enabled ||
    noPostsScore !== config.no_posts_score ||
    inviteChainEnabled !== config.invite_chain_enabled ||
    inviteChainScore !== config.invite_chain_score ||
    paymentDomainsEnabled !== config.payment_domains_enabled ||
    paymentDomainsScore !== config.payment_domains_score ||
    useCustomPaymentDomains !== (config.payment_domains_custom !== null) ||
    (useCustomPaymentDomains && paymentDomainListText !== (config.payment_domains_custom ?? DEFAULT_PAYMENT_DOMAINS).join(' ')) ||
    commercialDomainsEnabled !== config.commercial_domains_enabled ||
    commercialDomainsScore !== config.commercial_domains_score ||
    useCustomCommercialDomains !== (config.commercial_domains_custom !== null) ||
    (useCustomCommercialDomains && commercialDomainListText !== (config.commercial_domains_custom ?? DEFAULT_COMMERCIAL_DOMAINS).join(' ')) ||
    JSON.stringify(keywordLists) !== JSON.stringify(
      config.commercial_keyword_lists ??
      DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => ({ code: l.code, label: l.label, enabled: true, score: 12, custom: null }))
    ) ||
    JSON.stringify(customKeywordGroups) !== JSON.stringify(config.custom_keyword_groups ?? []) ||
    JSON.stringify(ipqsEmail) !== JSON.stringify({
      honeypotEnabled: config.ipqs_email_honeypot_enabled, honeypotScore: config.ipqs_email_honeypot_score,
      spamTrapEnabled: config.ipqs_email_spam_trap_enabled, spamTrapScore: config.ipqs_email_spam_trap_score,
      disposableEnabled: config.ipqs_email_disposable_enabled, disposableScore: config.ipqs_email_disposable_score,
      fraudEnabled: config.ipqs_email_fraud_enabled, fraudBands: config.ipqs_email_fraud_bands,
      recentAbuseEnabled: config.ipqs_email_recent_abuse_enabled, recentAbuseScore: config.ipqs_email_recent_abuse_score,
      leakedEnabled: config.ipqs_email_leaked_enabled, leakedScore: config.ipqs_email_leaked_score,
    } satisfies IpqsEmailState) ||
    JSON.stringify({ ...ipqsIp, countryEntries: normalizeCountryEntries(ipqsIp.countryEntries) }) !== JSON.stringify({
      botEnabled: config.ipqs_ip_bot_enabled, botScore: config.ipqs_ip_bot_score,
      fraudEnabled: config.ipqs_ip_fraud_enabled, fraudBands: config.ipqs_ip_fraud_bands,
      proxyEnabled: config.ipqs_ip_proxy_enabled, proxyScore: config.ipqs_ip_proxy_score,
      vpnEnabled: config.ipqs_ip_vpn_enabled, vpnScore: config.ipqs_ip_vpn_score,
      recentAbuseEnabled: config.ipqs_ip_recent_abuse_enabled, recentAbuseScore: config.ipqs_ip_recent_abuse_score,
      countryEnabled: config.ipqs_ip_country_enabled, countryEntries: config.ipqs_ip_country_entries ?? [],
    } satisfies IpqsIpState) ||
    JSON.stringify(usernameSignals) !== JSON.stringify(config.username_signals) ||
    JSON.stringify(emailSignals) !== JSON.stringify(config.email_signals) ||
    JSON.stringify(accountSignals) !== JSON.stringify(config.account_signals) ||
    JSON.stringify(activitySignals) !== JSON.stringify(config.activity_signals) ||
    JSON.stringify(postSignals) !== JSON.stringify(config.post_signals) ||
    JSON.stringify(ipSignals) !== JSON.stringify(config.ip_signals) ||
    welcomePostEnabled !== config.welcome_post_enabled ||
    (welcomePostTemplate || null) !== config.welcome_post_template ||
    welcomePostVisibility !== config.welcome_post_visibility ||
    welcomePostMinSeconds !== config.welcome_post_min_interaction_seconds ||
    welcomePostTooFastReplyEnabled !== config.welcome_post_too_fast_reply_enabled ||
    welcomePostTooFastReplyScore !== config.welcome_post_too_fast_reply_score ||
    welcomePostTooFastFavEnabled !== config.welcome_post_too_fast_fav_enabled ||
    welcomePostTooFastFavScore !== config.welcome_post_too_fast_fav_score ||
    welcomePostTooFastBoostEnabled !== config.welcome_post_too_fast_boost_enabled ||
    welcomePostTooFastBoostScore !== config.welcome_post_too_fast_boost_score ||
    ephemeralTokenMode !== config.ephemeral_token_mode ||
    ipVendor !== config.ip_reputation_vendor ||
    ipqsEnabled !== config.ipqs_enabled ||
    abuseipdbEnabled !== config.abuseipdb_enabled ||
    normalizeMessage(silenceActionMessage, DEFAULT_ACTION_MESSAGES.silenced) !== config.silence_action_message ||
    normalizeMessage(freezeActionMessage, DEFAULT_ACTION_MESSAGES.frozen) !== config.freeze_action_message ||
    normalizeMessage(suspendActionMessage, DEFAULT_ACTION_MESSAGES.suspended) !== config.suspend_action_message
  )

  const buildPayload = () => ({
    interval_enabled: intervalEnabled,
    interval_minutes: intervalMin,
    silence_threshold: silenceThreshold, silence_enabled: silenceEnabled,
    freeze_threshold: freezeThreshold, freeze_enabled: freezeEnabled,
    suspend_threshold: suspendThreshold, suspend_enabled: suspendEnabled,
    max_account_age_days: maxAccountAgeDays,
    timezone: timezone || null,
    suspicious_tlds_enabled: suspiciousTldsEnabled,
    suspicious_tlds_score: suspiciousTldsScore,
    suspicious_tlds_custom: useCustomTlds
      ? tldListText.split(/[\s,]+/).map((t) => t.toLowerCase().trim()).filter(Boolean)
      : null,
    not_common_provider_custom: useCustomCommonProviders
      ? commonProviderListText.split(/[\s,]+/).map((d) => d.toLowerCase().trim()).filter(Boolean)
      : null,
    common_tlds_enabled: commonTldsEnabled,
    common_tlds_score: commonTldsScore,
    common_tlds_custom: useCustomCommonTlds
      ? commonTldListText.split(/[\s,]+/).map((t) => t.toLowerCase().trim()).filter(Boolean)
      : null,
    subdomain_enabled: subdomainEnabled,
    subdomain_score: subdomainScore,
    night_signup_enabled: nightSignupEnabled,
    night_signup_score: nightSignupScore,
    language_check_enabled: languageCheckEnabled,
    language_check_score: languageCheckScore,
    homoglyph_matching_enabled: homoglyphMatchingEnabled,
    no_avatar_enabled: noAvatarEnabled,
    no_avatar_score: noAvatarScore,
    empty_bio_enabled: emptyBioEnabled,
    empty_bio_score: emptyBioScore,
    no_header_enabled: noHeaderEnabled,
    no_header_score: noHeaderScore,
    no_posts_enabled: noPostsEnabled,
    no_posts_score: noPostsScore,
    invite_chain_enabled: inviteChainEnabled,
    invite_chain_score: inviteChainScore,
    payment_domains_enabled: paymentDomainsEnabled,
    payment_domains_score: paymentDomainsScore,
    payment_domains_custom: useCustomPaymentDomains
      ? paymentDomainListText.split(/[\s,]+/).map((d) => d.toLowerCase().trim()).filter(Boolean)
      : null,
    commercial_domains_enabled: commercialDomainsEnabled,
    commercial_domains_score: commercialDomainsScore,
    commercial_domains_custom: useCustomCommercialDomains
      ? commercialDomainListText.split(/[\s,]+/).map((d) => d.toLowerCase().trim()).filter(Boolean)
      : null,
    commercial_keyword_lists: keywordLists,
    custom_keyword_groups: customKeywordGroups,
    ipqs_email_honeypot_enabled: ipqsEmail.honeypotEnabled,
    ipqs_email_honeypot_score: ipqsEmail.honeypotScore,
    ipqs_email_spam_trap_enabled: ipqsEmail.spamTrapEnabled,
    ipqs_email_spam_trap_score: ipqsEmail.spamTrapScore,
    ipqs_email_disposable_enabled: ipqsEmail.disposableEnabled,
    ipqs_email_disposable_score: ipqsEmail.disposableScore,
    ipqs_email_fraud_enabled: ipqsEmail.fraudEnabled,
    ipqs_email_fraud_bands: ipqsEmail.fraudBands,
    ipqs_email_recent_abuse_enabled: ipqsEmail.recentAbuseEnabled,
    ipqs_email_recent_abuse_score: ipqsEmail.recentAbuseScore,
    ipqs_email_leaked_enabled: ipqsEmail.leakedEnabled,
    ipqs_email_leaked_score: ipqsEmail.leakedScore,
    ipqs_ip_bot_enabled: ipqsIp.botEnabled,
    ipqs_ip_bot_score: ipqsIp.botScore,
    ipqs_ip_fraud_enabled: ipqsIp.fraudEnabled,
    ipqs_ip_fraud_bands: ipqsIp.fraudBands,
    ipqs_ip_proxy_enabled: ipqsIp.proxyEnabled,
    ipqs_ip_proxy_score: ipqsIp.proxyScore,
    ipqs_ip_vpn_enabled: ipqsIp.vpnEnabled,
    ipqs_ip_vpn_score: ipqsIp.vpnScore,
    ipqs_ip_recent_abuse_enabled: ipqsIp.recentAbuseEnabled,
    ipqs_ip_recent_abuse_score: ipqsIp.recentAbuseScore,
    ipqs_ip_country_enabled: ipqsIp.countryEnabled,
    ipqs_ip_country_entries: normalizeCountryEntries(ipqsIp.countryEntries) || null,
    username_signals: usernameSignals,
    email_signals: emailSignals,
    account_signals: accountSignals,
    activity_signals: activitySignals,
    post_signals: postSignals,
    ip_signals: ipSignals,
    welcome_post_enabled: welcomePostEnabled,
    welcome_post_template: welcomePostTemplate || null,
    welcome_post_visibility: welcomePostVisibility,
    welcome_post_min_interaction_seconds: welcomePostMinSeconds,
    welcome_post_too_fast_reply_enabled: welcomePostTooFastReplyEnabled,
    welcome_post_too_fast_reply_score: welcomePostTooFastReplyScore,
    welcome_post_too_fast_fav_enabled: welcomePostTooFastFavEnabled,
    welcome_post_too_fast_fav_score: welcomePostTooFastFavScore,
    welcome_post_too_fast_boost_enabled: welcomePostTooFastBoostEnabled,
    welcome_post_too_fast_boost_score: welcomePostTooFastBoostScore,
    ephemeral_token_mode: ephemeralTokenMode,
    ip_reputation_vendor: ipVendor,
    ipqs_enabled: ipqsEnabled,
    abuseipdb_enabled: abuseipdbEnabled,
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
    maxAccountAgeDays, setMaxAccountAgeDays,
    timezone, setTimezone,
    // tld / domain / keyword settings
    suspiciousTldsEnabled, setSuspiciousTldsEnabled,
    suspiciousTldsScore, setSuspiciousTldsScore,
    useCustomTlds, setUseCustomTlds,
    tldListText, setTldListText,
    useCustomCommonProviders, setUseCustomCommonProviders,
    commonProviderListText, setCommonProviderListText,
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
    // welcome post
    welcomePostEnabled, setWelcomePostEnabled,
    welcomePostTemplate, setWelcomePostTemplate,
    welcomePostVisibility, setWelcomePostVisibility,
    welcomePostMinSeconds, setWelcomePostMinSeconds,
    welcomePostTooFastReplyEnabled, setWelcomePostTooFastReplyEnabled,
    welcomePostTooFastReplyScore, setWelcomePostTooFastReplyScore,
    welcomePostTooFastFavEnabled, setWelcomePostTooFastFavEnabled,
    welcomePostTooFastFavScore, setWelcomePostTooFastFavScore,
    welcomePostTooFastBoostEnabled, setWelcomePostTooFastBoostEnabled,
    welcomePostTooFastBoostScore, setWelcomePostTooFastBoostScore,
    welcomePostScopeError, setWelcomePostScopeError,
    // token storage
    ephemeralTokenMode, setEphemeralTokenMode,
    // ip reputation vendor + per-vendor enabled
    ipVendor, setIpVendor,
    ipqsEnabled, setIpqsEnabled,
    abuseipdbEnabled, setAbuseipdbEnabled,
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
    computeIsDirty,
    buildPayload,
  }
}
