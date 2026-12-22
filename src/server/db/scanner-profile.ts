import { SCANNER_CONFIG_DEFAULTS as D } from './scanner-config-defaults.js'
import { getScannerConfigWithBaseline, type ScannerConfig } from './scanner-config.js'
import { effectiveMatchTiers, isMatchTierSignal, type MatchTier } from '../../shared/scanner-signal-configs.js'

interface PublicDiffItem {
  key: string
  label: string
  value: boolean | number | string
  default_value: boolean | number | string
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
  { key: 'reject_enabled',                     section: 'Actions',        label: 'Reject pending accounts' },
  { key: 'reject_threshold',                   section: 'Actions',        label: 'Reject threshold' },
  { key: 'approve_enabled',                    section: 'Actions',        label: 'Approve pending accounts' },
  { key: 'approve_threshold',                  section: 'Actions',        label: 'Approve threshold' },
  { key: 'max_account_age_days',               section: 'Actions',        label: 'Account age window (days)' },
  { key: 'interval_enabled',                   section: 'Scheduling',     label: 'Interval scanning' },
  { key: 'interval_minutes',                   section: 'Scheduling',     label: 'Scan interval (minutes)' },
]

// The signal JSON blobs hold a mix of {enabled, score} and {enabled}-only
// checks. `hasScore: false` entries (homoglyphMatching, fraudScore, whose
// real payload is a `bands` array) only ever diff on `enabled`.
type MiscConfigKey = 'ipqs_email_signals' | 'ipqs_ip_signals' | 'misc_signals'
interface MiscFieldMeta { configKey: MiscConfigKey; signalKey: string; section: string; label: string; hasScore: boolean }

const MISC_FIELDS: MiscFieldMeta[] = [
  { configKey: 'misc_signals', signalKey: 'suspiciousTlds', section: 'Email domain', label: 'Suspicious email TLD', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'commonTlds', section: 'Email domain', label: 'Common email TLD', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'subdomain', section: 'Email domain', label: 'Email subdomain', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'paymentDomains', section: 'Email domain', label: 'Payment domain email', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'commercialDomains', section: 'Email domain', label: 'Commercial domain email', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'noAvatar', section: 'Profile flags', label: 'No avatar', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'emptyBio', section: 'Profile flags', label: 'Empty bio', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'noHeader', section: 'Profile flags', label: 'No header image', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'noPosts', section: 'Profile flags', label: 'No posts', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'nightSignup', section: 'Profile flags', label: 'Late night signup', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'languageCheck', section: 'Profile flags', label: 'Language mismatch check', hasScore: true },
  { configKey: 'misc_signals', signalKey: 'homoglyphMatching', section: 'Profile flags', label: 'Homoglyph matching', hasScore: false },
  { configKey: 'ipqs_email_signals', signalKey: 'honeypot', section: 'IPQS', label: 'Email honeypot', hasScore: true },
  { configKey: 'ipqs_email_signals', signalKey: 'spamTrap', section: 'IPQS', label: 'Email spam trap', hasScore: true },
  { configKey: 'ipqs_email_signals', signalKey: 'disposable', section: 'IPQS', label: 'Disposable email', hasScore: true },
  { configKey: 'ipqs_email_signals', signalKey: 'fraudScore', section: 'IPQS', label: 'Email fraud score', hasScore: false },
  { configKey: 'ipqs_email_signals', signalKey: 'recentAbuse', section: 'IPQS', label: 'Email recent abuse', hasScore: true },
  { configKey: 'ipqs_email_signals', signalKey: 'leaked', section: 'IPQS', label: 'Leaked email', hasScore: true },
  { configKey: 'ipqs_ip_signals', signalKey: 'bot', section: 'IPQS', label: 'IP bot detection', hasScore: true },
  { configKey: 'ipqs_ip_signals', signalKey: 'fraudScore', section: 'IPQS', label: 'IP fraud score', hasScore: false },
  { configKey: 'ipqs_ip_signals', signalKey: 'proxy', section: 'IPQS', label: 'IP proxy detection', hasScore: true },
  { configKey: 'ipqs_ip_signals', signalKey: 'vpn', section: 'IPQS', label: 'IP VPN detection', hasScore: true },
  { configKey: 'ipqs_ip_signals', signalKey: 'recentAbuse', section: 'IPQS', label: 'IP recent abuse', hasScore: true },
]

type SignalRecord = Record<string, { enabled: boolean; score: number; matchTiers?: unknown }>

// e.g. "1+ others: 10, 2+ others: 20", lowest count first.
function describeMatchTiers(tiers: MatchTier[]): string {
  return [...tiers].sort((a, b) => a.count - b.count).map((t) => `${t.count}+ other${t.count === 1 ? '' : 's'}: ${t.score}`).join(', ')
}
type SignalConfigKey = keyof Pick<ScannerConfig, 'username_signals' | 'email_signals' | 'account_signals' | 'activity_signals' | 'post_signals' | 'ip_signals'>

const SIGNAL_GROUPS: Array<{ configKey: SignalConfigKey; section: string; labels: Record<string, string> }> = [
  {
    configKey: 'username_signals', section: 'Username signals',
    labels: {
      trailingDigits: 'Trailing digits', digitRatio: 'High digit ratio', vowelRatio: 'Low vowel ratio',
      hex: 'Hex/UUID-like username', length: 'Long username', consonantRun: 'Consonant run', botPattern: 'Bot name pattern',
      similarUsername: 'Similar username in batch', usernameTemplate: 'Username template in batch',
      numberedUsername: 'Numbered username series in batch',
    },
  },
  {
    configKey: 'email_signals', section: 'Email address signals',
    labels: {
      disposableLocal: 'Disposable domain', notCommonProvider: 'Uncommon provider', noMx: 'No MX record',
      mxDisposable: 'Disposable MX provider', stopForumSpam: 'Stop Forum Spam', gravatar: 'Gravatar (trust signal)',
      spfMissing: 'Missing SPF record', spfPermissive: 'Permissive SPF policy', dmarcMissing: 'Missing DMARC',
      dmarcPolicyNone: 'DMARC monitoring only', domainUnreachable: 'Unreachable domain',
      domainNumbers: 'Numbers in domain', localDigits: 'Digits in email local part', localVowelRatio: 'Low vowels in email local part',
      sharedMailbox: 'Shared inbox in batch', sharedEmailDomain: 'Shared email domain in batch',
    },
  },
  {
    configKey: 'account_signals', section: 'Account signals',
    labels: {
      earlyAvatar: 'Early avatar', earlyLinks: 'Early profile links', earlyBio: 'Early bio',
      bioRandomChars: 'Random bio characters', bioConsonantRun: 'Consonant run in bio',
      botSelfReport: 'Self-identified bot', displayNameUrl: 'URL in display name',
      displayNameCaps: 'All-caps display name', displayNameEmoji: 'Heavy emoji display name',
      displayNameBusiness: 'Business entity suffix', sharedDisplayName: 'Shared display name', noDisplayName: 'No display name',
      profilePrice: 'Price/currency in profile', profilePhone: 'Phone number in profile',
      profileBusinessEmoji: 'Business emoji in profile', languageMismatch: 'Language mismatch',
      commercialPromo: 'Commercial promo link', invisibleChars: 'Invisible/zero-width chars',
    },
  },
  {
    configKey: 'activity_signals', section: 'Activity signals',
    labels: {
      followingFast: 'Fast following', earlyPost: 'Early post', postRate: 'High post rate',
      fastConfirmation: 'Fast email confirmation', inviteRequestShort: 'Short invite request',
      inviteRequestRepeats: 'Repeated chars in invite',
      inviteRequestEqualsUsername: 'Invite request matches username',
      inviteRequestDuplicate: 'Duplicate invite request', inviteRequestNearDuplicate: 'Near-duplicate invite request',
      firstFollowBskyBridgy: 'Bluesky bridge follow',
    },
  },
  {
    configKey: 'post_signals', section: 'Post signals',
    labels: {
      duplicatePosts: 'Duplicate posts', hashtagSpam: 'Hashtag spam', mentionSpam: 'Mention spam',
      paymentLink: 'Payment links in posts', urlOnly: 'URL-only posts', burstPosting: 'Burst posting',
      strangerReplies: 'Reply-only activity, zero follows',
      appNamedAfterUsername: 'App named after username',
    },
  },
  {
    configKey: 'ip_signals', section: 'IP signals',
    labels: { torExit: 'Tor exit node', sharedIp: 'Shared IP address', sharedSubnet: 'Shared IP subnet', knownVpsHost: 'Known VPS/hosting provider' },
  },
]

export function getPublicScannerProfile(instanceId: string, instanceUrl: string): PublicScannerProfile | null {
  // Signals diff against what this instance started with, so one added later
  // (off for it) doesn't show as the admin's choice.
  const { config, baseline } = getScannerConfigWithBaseline(instanceId)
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

  // ipqs_email_signals / ipqs_ip_signals / misc_signals: mixed-shape checks
  for (const f of MISC_FIELDS) {
    const def = (baseline[f.configKey] as unknown as Record<string, { enabled: boolean; score?: number }>)[f.signalKey]
    const cur = (config[f.configKey] as unknown as Record<string, { enabled: boolean; score?: number }>)[f.signalKey]
    if (!cur) continue
    if (cur.enabled !== def.enabled) {
      push(f.section, { key: `${f.configKey}.${f.signalKey}.enabled`, label: f.label, value: cur.enabled, default_value: def.enabled })
    }
    if (f.hasScore && cur.score !== def.score) {
      push(f.section, { key: `${f.configKey}.${f.signalKey}.score`, label: `${f.label} score`, value: cur.score as number, default_value: def.score as number })
    }
  }

  // Signal config objects (username, email, account, activity, post, ip)
  for (const group of SIGNAL_GROUPS) {
    const current = config[group.configKey] as unknown as SignalRecord
    for (const [signalKey, def] of Object.entries(baseline[group.configKey] as unknown as SignalRecord)) {
      const cur = current[signalKey]
      if (!cur) continue
      const label = group.labels[signalKey] ?? signalKey
      if (cur.enabled !== def.enabled) {
        push(group.section, { key: `${group.configKey}.${signalKey}.enabled`, label, value: cur.enabled, default_value: def.enabled })
      }
      // Batch-match signals score by tiers instead of a single score.
      if (isMatchTierSignal(signalKey)) {
        const curTiers = describeMatchTiers(effectiveMatchTiers(cur, signalKey))
        const defTiers = describeMatchTiers(effectiveMatchTiers(def, signalKey))
        if (curTiers !== defTiers) {
          push(group.section, { key: `${group.configKey}.${signalKey}.matchTiers`, label: `${label} match scores`, value: curTiers, default_value: defTiers })
        }
      } else if (cur.score !== def.score) {
        push(group.section, { key: `${group.configKey}.${signalKey}.score`, label: `${label} score`, value: cur.score, default_value: def.score })
      }
    }
  }

  // The similar-username signal's own options, beyond enabled/score.
  const similarCur = config.username_signals.similarUsername
  const similarDef = baseline.username_signals.similarUsername
  if (similarCur.minLength !== similarDef.minLength) {
    push('Username signals', {
      key: 'username_signals.similarUsername.minLength', label: 'Similar username minimum length',
      value: similarCur.minLength, default_value: similarDef.minLength,
    })
  }
  if (similarCur.strictness !== similarDef.strictness) {
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
    push('Username signals', {
      key: 'username_signals.similarUsername.strictness', label: 'Similar username strictness',
      value: cap(similarCur.strictness), default_value: cap(similarDef.strictness),
    })
  }

  // The username-template signal's own options.
  const tplCur = config.username_signals.usernameTemplate
  const tplDef = baseline.username_signals.usernameTemplate
  const tplLabels = {
    minTailLength: 'Username template minimum tail length',
    maxPrefixLength: 'Username template maximum prefix length',
    prefixMatch: 'Username template prefix matching',
    hexTails: 'Username template counts hex tails',
    digitTails: 'Username template counts digit tails',
  } as const
  const show = (v: boolean | number | string) => v === 'exact' ? 'Exact prefix' : v === 'length' ? 'Same prefix length' : v
  for (const [field, label] of Object.entries(tplLabels) as [keyof typeof tplLabels, string][]) {
    if (tplCur[field] === tplDef[field]) continue
    push('Username signals', {
      key: `username_signals.usernameTemplate.${field}`, label, value: show(tplCur[field]), default_value: show(tplDef[field]),
    })
  }

  // Custom TLD / domain lists (null = use built-in list)
  const customLists: Array<{ key: string; section: string; label: string; value: string[] | null }> = [
    { key: 'suspicious_tlds_custom',    section: 'Email domain', label: 'Suspicious TLD custom list',    value: config.suspicious_tlds_custom },
    { key: 'common_tlds_custom',        section: 'Email domain', label: 'Common TLD custom list',        value: config.common_tlds_custom },
    { key: 'payment_domains_custom',    section: 'Email domain', label: 'Payment domain custom list',    value: config.payment_domains_custom },
    { key: 'commercial_domains_custom', section: 'Email domain', label: 'Commercial domain custom list', value: config.commercial_domains_custom },
    { key: 'disposable_custom',         section: 'Email domain', label: 'Custom disposable domain list', value: config.disposable_custom },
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
