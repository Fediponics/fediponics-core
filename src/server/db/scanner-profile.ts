import { SCANNER_CONFIG_DEFAULTS as D } from './scanner-config-defaults.js'
import { DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS } from '../../shared/scanner-signal-configs.js'
import { getOrCreateScannerConfig, type ScannerConfig } from './scanner-config.js'

interface PublicDiffItem {
  key: string
  label: string
  value: boolean | number
  default_value: boolean | number
  words?: string[]
  targets?: { displayName: boolean; bio: boolean; posts: boolean }
}

export interface PublicDiffSection {
  label: string
  items: PublicDiffItem[]
}

export interface PublicScannerProfile {
  instance_url: string
  scanner_enabled: boolean
  sections: PublicDiffSection[]
}

const PUBLIC_PROFILE_FIELDS: Array<{ key: keyof typeof D; section: string; label: string }> = [
  { key: 'silence_enabled',                    section: 'Actions',        label: 'Silence action' },
  { key: 'silence_threshold',                  section: 'Actions',        label: 'Silence threshold' },
  { key: 'freeze_enabled',                     section: 'Actions',        label: 'Freeze action' },
  { key: 'freeze_threshold',                   section: 'Actions',        label: 'Freeze threshold' },
  { key: 'suspend_enabled',                    section: 'Actions',        label: 'Suspend action' },
  { key: 'suspend_threshold',                  section: 'Actions',        label: 'Suspend threshold' },
  { key: 'max_account_age_days',               section: 'Actions',        label: 'Account age window (days)' },
  { key: 'interval_enabled',                   section: 'Scheduling',     label: 'Interval scanning' },
  { key: 'interval_minutes',                   section: 'Scheduling',     label: 'Scan interval (minutes)' },
  { key: 'suspicious_tlds_enabled',            section: 'Email domain',   label: 'Suspicious email TLD' },
  { key: 'suspicious_tlds_score',              section: 'Email domain',   label: 'Suspicious TLD score' },
  { key: 'common_tlds_enabled',                section: 'Email domain',   label: 'Common email TLD' },
  { key: 'common_tlds_score',                  section: 'Email domain',   label: 'Common TLD score' },
  { key: 'subdomain_enabled',                  section: 'Email domain',   label: 'Email subdomain' },
  { key: 'subdomain_score',                    section: 'Email domain',   label: 'Email subdomain score' },
  { key: 'payment_domains_enabled',            section: 'Email domain',   label: 'Payment domain email' },
  { key: 'payment_domains_score',              section: 'Email domain',   label: 'Payment domain score' },
  { key: 'commercial_domains_enabled',         section: 'Email domain',   label: 'Commercial domain email' },
  { key: 'commercial_domains_score',           section: 'Email domain',   label: 'Commercial domain score' },
  { key: 'no_avatar_enabled',                  section: 'Profile flags',  label: 'No avatar' },
  { key: 'no_avatar_score',                    section: 'Profile flags',  label: 'No avatar score' },
  { key: 'empty_bio_enabled',                  section: 'Profile flags',  label: 'Empty bio' },
  { key: 'empty_bio_score',                    section: 'Profile flags',  label: 'Empty bio score' },
  { key: 'no_header_enabled',                  section: 'Profile flags',  label: 'No header image' },
  { key: 'no_header_score',                    section: 'Profile flags',  label: 'No header image score' },
  { key: 'no_posts_enabled',                   section: 'Profile flags',  label: 'No posts' },
  { key: 'no_posts_score',                     section: 'Profile flags',  label: 'No posts score' },
  { key: 'night_signup_enabled',               section: 'Profile flags',  label: 'Late night signup' },
  { key: 'night_signup_score',                 section: 'Profile flags',  label: 'Late night signup score' },
  { key: 'language_check_enabled',             section: 'Profile flags',  label: 'Language mismatch check' },
  { key: 'homoglyph_matching_enabled',         section: 'Profile flags',  label: 'Homoglyph matching' },
  { key: 'ipqs_email_honeypot_enabled',        section: 'IPQS',           label: 'Email honeypot' },
  { key: 'ipqs_email_honeypot_score',          section: 'IPQS',           label: 'Email honeypot score' },
  { key: 'ipqs_email_spam_trap_enabled',       section: 'IPQS',           label: 'Email spam trap' },
  { key: 'ipqs_email_spam_trap_score',         section: 'IPQS',           label: 'Email spam trap score' },
  { key: 'ipqs_email_disposable_enabled',      section: 'IPQS',           label: 'Disposable email' },
  { key: 'ipqs_email_disposable_score',        section: 'IPQS',           label: 'Disposable email score' },
  { key: 'ipqs_email_fraud_enabled',           section: 'IPQS',           label: 'Email fraud score' },
  { key: 'ipqs_email_recent_abuse_enabled',    section: 'IPQS',           label: 'Email recent abuse' },
  { key: 'ipqs_email_recent_abuse_score',      section: 'IPQS',           label: 'Email recent abuse score' },
  { key: 'ipqs_email_leaked_enabled',          section: 'IPQS',           label: 'Leaked email' },
  { key: 'ipqs_email_leaked_score',            section: 'IPQS',           label: 'Leaked email score' },
  { key: 'ipqs_ip_bot_enabled',                section: 'IPQS',           label: 'IP bot detection' },
  { key: 'ipqs_ip_bot_score',                  section: 'IPQS',           label: 'IP bot score' },
  { key: 'ipqs_ip_fraud_enabled',              section: 'IPQS',           label: 'IP fraud score' },
  { key: 'ipqs_ip_proxy_enabled',              section: 'IPQS',           label: 'IP proxy detection' },
  { key: 'ipqs_ip_proxy_score',                section: 'IPQS',           label: 'IP proxy score' },
  { key: 'ipqs_ip_vpn_enabled',                section: 'IPQS',           label: 'IP VPN detection' },
  { key: 'ipqs_ip_vpn_score',                  section: 'IPQS',           label: 'IP VPN score' },
  { key: 'ipqs_ip_recent_abuse_enabled',       section: 'IPQS',           label: 'IP recent abuse' },
  { key: 'ipqs_ip_recent_abuse_score',         section: 'IPQS',           label: 'IP recent abuse score' },
  { key: 'welcome_post_enabled',               section: 'Welcome post',   label: 'Welcome post' },
  { key: 'welcome_post_min_interaction_seconds', section: 'Welcome post', label: 'Min interaction window (seconds)' },
  { key: 'welcome_post_too_fast_reply_enabled', section: 'Welcome post',  label: 'Too-fast reply' },
  { key: 'welcome_post_too_fast_reply_score',  section: 'Welcome post',   label: 'Too-fast reply score' },
  { key: 'welcome_post_too_fast_fav_enabled',  section: 'Welcome post',   label: 'Too-fast favourite' },
  { key: 'welcome_post_too_fast_fav_score',    section: 'Welcome post',   label: 'Too-fast favourite score' },
  { key: 'welcome_post_too_fast_boost_enabled', section: 'Welcome post',  label: 'Too-fast boost' },
  { key: 'welcome_post_too_fast_boost_score',  section: 'Welcome post',   label: 'Too-fast boost score' },
]

type SignalRecord = Record<string, { enabled: boolean; score: number }>
type SignalConfigKey = keyof Pick<ScannerConfig, 'username_signals' | 'email_signals' | 'account_signals' | 'activity_signals' | 'post_signals' | 'ip_signals'>

const SIGNAL_GROUPS: Array<{ configKey: SignalConfigKey; section: string; defaults: SignalRecord; labels: Record<string, string> }> = [
  {
    configKey: 'username_signals', section: 'Username signals',
    defaults: DEFAULT_USERNAME_SIGNALS as unknown as SignalRecord,
    labels: {
      trailingDigits: 'Trailing digits', digitRatio: 'High digit ratio', vowelRatio: 'Low vowel ratio',
      hex: 'Hex/UUID-like username', length: 'Long username', consonantRun: 'Consonant run', botPattern: 'Bot name pattern',
    },
  },
  {
    configKey: 'email_signals', section: 'Email address signals',
    defaults: DEFAULT_EMAIL_SIGNALS as unknown as SignalRecord,
    labels: {
      disposableLocal: 'Disposable domain', notCommonProvider: 'Uncommon provider', noMx: 'No MX record',
      mxDisposable: 'Disposable MX provider', stopForumSpam: 'Stop Forum Spam', gravatar: 'Gravatar (trust signal)',
      spfMissing: 'Missing SPF record', spfPermissive: 'Permissive SPF policy', dmarcMissing: 'Missing DMARC',
      dmarcPolicyNone: 'DMARC monitoring only', domainUnreachable: 'Unreachable domain',
      domainNumbers: 'Numbers in domain', localDigits: 'Digits in email local part', localVowelRatio: 'Low vowels in email local part',
    },
  },
  {
    configKey: 'account_signals', section: 'Account signals',
    defaults: DEFAULT_ACCOUNT_SIGNALS as unknown as SignalRecord,
    labels: {
      earlyAvatar: 'Early avatar', earlyLinks: 'Early profile links', earlyBio: 'Early bio',
      bioRandomChars: 'Random bio characters', bioConsonantRun: 'Consonant run in bio',
      botSelfReport: 'Self-identified bot', displayNameUrl: 'URL in display name',
      displayNameCaps: 'All-caps display name', displayNameEmoji: 'Heavy emoji display name',
      displayNameBusiness: 'Business entity suffix', noDisplayName: 'No display name',
      profilePrice: 'Price/currency in profile', profilePhone: 'Phone number in profile',
      profileBusinessEmoji: 'Business emoji in profile', languageMismatch: 'Language mismatch',
      commercialPromo: 'Commercial promo link', invisibleChars: 'Invisible/zero-width chars',
    },
  },
  {
    configKey: 'activity_signals', section: 'Activity signals',
    defaults: DEFAULT_ACTIVITY_SIGNALS as unknown as SignalRecord,
    labels: {
      followingFast: 'Fast following', earlyPost: 'Early post', postRate: 'High post rate',
      fastConfirmation: 'Fast email confirmation', inviteRequestShort: 'Short invite request',
      inviteRequestRepeats: 'Repeated chars in invite',
      inviteRequestEqualsUsername: 'Invite request matches username',
      firstFollowBskyBridgy: 'Bluesky bridge follow',
    },
  },
  {
    configKey: 'post_signals', section: 'Post signals',
    defaults: DEFAULT_POST_SIGNALS as unknown as SignalRecord,
    labels: {
      duplicatePosts: 'Duplicate posts', hashtagSpam: 'Hashtag spam', mentionSpam: 'Mention spam',
      paymentLink: 'Payment links in posts', urlOnly: 'URL-only posts', burstPosting: 'Burst posting',
    },
  },
  {
    configKey: 'ip_signals', section: 'IP signals',
    defaults: DEFAULT_IP_SIGNALS as unknown as SignalRecord,
    labels: { torExit: 'Tor exit node', sharedIp: 'Shared IP address' },
  },
]

export function getPublicScannerProfile(instanceId: number, instanceUrl: string): PublicScannerProfile | null {
  const config = getOrCreateScannerConfig(instanceId)
  if (!config.public_scanner_profile) return null

  const sectionMap = new Map<string, PublicDiffItem[]>()

  const push = (section: string, item: PublicDiffItem) => {
    const items = sectionMap.get(section) ?? []
    items.push(item)
    sectionMap.set(section, items)
  }

  // Flat scalar fields
  for (const field of PUBLIC_PROFILE_FIELDS) {
    const defaultVal = D[field.key] as boolean | number
    const currentVal = config[field.key] as boolean | number
    if (currentVal !== defaultVal) push(field.section, { key: field.key, label: field.label, value: currentVal, default_value: defaultVal })
  }

  // Signal config objects (username, email, account, activity, post, ip)
  for (const group of SIGNAL_GROUPS) {
    const current = config[group.configKey] as unknown as SignalRecord
    for (const [signalKey, def] of Object.entries(group.defaults)) {
      const cur = current[signalKey]
      if (!cur) continue
      const label = group.labels[signalKey] ?? signalKey
      if (cur.enabled !== def.enabled) {
        push(group.section, { key: `${group.configKey}.${signalKey}.enabled`, label, value: cur.enabled, default_value: def.enabled })
      }
      if (cur.score !== def.score) {
        push(group.section, { key: `${group.configKey}.${signalKey}.score`, label: `${label} score`, value: cur.score, default_value: def.score })
      }
    }
  }

  // Custom TLD / domain lists (null = use built-in list)
  const customLists: Array<{ key: string; section: string; label: string; value: string[] | null }> = [
    { key: 'suspicious_tlds_custom',    section: 'Email domain', label: 'Suspicious TLD custom list',    value: config.suspicious_tlds_custom },
    { key: 'common_tlds_custom',        section: 'Email domain', label: 'Common TLD custom list',        value: config.common_tlds_custom },
    { key: 'payment_domains_custom',    section: 'Email domain', label: 'Payment domain custom list',    value: config.payment_domains_custom },
    { key: 'commercial_domains_custom', section: 'Email domain', label: 'Commercial domain custom list', value: config.commercial_domains_custom },
  ]
  for (const list of customLists) {
    if (list.value && list.value.length > 0) {
      push(list.section, { key: list.key, label: list.label, value: true, default_value: false, words: list.value })
    }
  }

  // Commercial keyword lists (defaults: enabled=true, score=12, custom=null)
  if (config.commercial_keyword_lists && config.commercial_keyword_lists.length > 0) {
    for (const list of config.commercial_keyword_lists) {
      if (!list.enabled) {
        push('Commercial keyword lists', { key: `commercial_keyword_lists.${list.code}.enabled`, label: list.label, value: false, default_value: true })
      }
      if (list.score !== 12) {
        push('Commercial keyword lists', { key: `commercial_keyword_lists.${list.code}.score`, label: `${list.label} score`, value: list.score, default_value: 12 })
      }
      if (list.custom !== null && list.custom.length > 0) {
        push('Commercial keyword lists', { key: `commercial_keyword_lists.${list.code}.custom`, label: `${list.label} custom words`, value: true, default_value: false, words: list.custom })
      }
    }
  }

  // Custom keyword groups (always a diff — none exist by default)
  if (config.custom_keyword_groups && config.custom_keyword_groups.length > 0) {
    for (const group of config.custom_keyword_groups) {
      push('Custom keyword groups', {
        key: `custom_keyword_groups.${group.id}.enabled`,
        label: group.label,
        value: group.enabled,
        default_value: false,
        words: group.words,
        targets: group.targets,
      })
      push('Custom keyword groups', {
        key: `custom_keyword_groups.${group.id}.score`,
        label: `${group.label} score`,
        value: group.score,
        default_value: 0,
      })
    }
  }

  const sections: PublicDiffSection[] = []
  for (const [label, items] of sectionMap) sections.push({ label, items })

  return { instance_url: instanceUrl, scanner_enabled: config.enabled, sections }
}
