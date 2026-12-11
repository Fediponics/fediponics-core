// Human-readable labels for the machine-readable signal keys the scorers
// emit. Display-only, e.g. 'disposableLocal' → "Disposable email
// provider". A missing key falls back to the raw key.
export const SIGNAL_LABELS: Record<string, string> = {
  // username
  trailingDigits: 'Username ends with digits',
  digitRatio: 'Username is mostly digits',
  vowelRatio: 'Username has almost no vowels',
  hex: 'Username looks like a UUID/hex string',
  length: 'Unusually long username',
  consonantRun: 'Username has a long consonant run',
  botPattern: 'Username matches a bot naming template',
  similarUsername: 'Username similar to others in batch',
  usernameTemplate: 'Username follows the same template as others in batch',
  // email
  disposableLocal: 'Disposable email provider',
  disposableAlt: 'Disposable email provider (alt list)',
  disposableCustom: 'Disposable email domain (custom list)',
  disposableAlias: 'Email alias/forwarding service',
  ipqsHoneypot: 'Email is a honeypot/spam trap (IPQS)',
  ipqsSpamTrap: 'Email has high spam-trap score (IPQS)',
  ipqsDisposable: 'Email is disposable (IPQS)',
  ipqsFraudScore: 'Email fraud score (IPQS)',
  ipqsRecentAbuse: 'Email has recent abuse history (IPQS)',
  ipqsLeaked: 'Email found in a data breach (IPQS)',
  suspiciousTld: 'Suspicious email TLD',
  uncommonTld: 'Uncommon email TLD',
  notCommonProvider: 'Not a common email provider',
  noMx: 'Email domain has no MX records',
  mxDisposable: "Email domain's MX is a disposable provider",
  mxCustomProvider: "Email domain's MX matches a custom provider list entry",
  stopForumSpam: 'Email found in Stop Forum Spam',
  gravatar: 'Email has a Gravatar (good signal)',
  spfMissing: 'Email domain has no SPF record',
  spfPermissive: 'Email domain SPF allows all senders',
  dmarcMissing: 'Email domain has no DMARC policy',
  dmarcPolicyNone: 'Email domain DMARC is p=none',
  domainUnreachable: 'Email domain does not respond on HTTPS',
  domainAge: 'Email domain was registered recently',
  domainNumbers: 'Email domain contains numbers',
  subdomain: 'Email domain has subdomains',
  localDigits: 'Email local part has consecutive digits',
  localVowelRatio: 'Email local part has very few vowels',
  sharedMailbox: 'Same email inbox as others in batch',
  sharedEmailDomain: 'Uncommon email domain shared across batch',
  // account
  noAvatar: 'No profile picture',
  earlyAvatar: 'Avatar set within 1 min of creation',
  earlyLinks: 'Profile links added right after creation',
  emptyBio: 'Empty bio',
  earlyBio: 'Bio added within 1 min of creation',
  bioRandomChars: 'Bio looks like random characters',
  bioConsonantRun: 'Bio has a long consonant run',
  languageMismatch: "Bio language doesn't match instance",
  botSelfReport: 'Account self-identifies as a bot',
  noHeader: 'No header/banner image',
  displayNameUrl: 'Display name contains a URL',
  displayNameCaps: 'Display name is all-caps',
  displayNameEmoji: 'Display name has excessive emoji',
  displayNameBusiness: 'Display name has a business suffix',
  sharedDisplayName: 'Display name shared across batch',
  noDisplayName: 'No display name set',
  fieldsPaymentLink: 'Profile fields have a payment link',
  fieldsCommercialLink: 'Profile fields have a commercial link',
  profilePrice: 'Profile/post has a price/currency pattern',
  profilePhone: 'Profile/post has a phone number',
  profileBusinessEmoji: 'Profile/post has commercial emoji',
  bioContactInfo: 'Bio bundles multiple contact methods',
  commercialPromo: 'Profile/post has a cross-platform promo link',
  profilePaymentLink: 'Profile/post has a payment/fundraising link',
  invisibleChars: 'Profile/post has invisible/zero-width chars',
  decorativeScript: 'Name/bio uses a decorative Unicode font',
  commercialKeyword: 'Profile/post has commercial keywords',
  customKeyword: 'Profile/post has custom-list keywords',
  noPosts: 'Zero posts',
  // activity
  followingFast: 'Following many accounts very fast',
  firstFollowBskyBridgy: 'First follow is the Bluesky bridge bot',
  nightSignup: 'Account created in the middle of the night',
  earlyPost: 'Posted within minutes of registration',
  postRate: 'High post rate',
  inviteRequestEmpty: 'No reason given on approval signup',
  inviteRequestNoField: 'Reason given where the signup form has none',
  inviteRequestShort: 'Very short invite request',
  inviteRequestTooShort: 'Short, low-effort invite request',
  inviteRequestRepeats: 'Repeated characters in invite request',
  inviteRequestEqualsUsername: 'Invite request matches the username',
  inviteRequestPromoKeywords: 'Invite request has promo keywords/link',
  inviteRequestDuplicate: 'Identical invite request across batch',
  inviteRequestNearDuplicate: 'Near-identical invite request across batch',
  inviteRequestBurst: 'Invite request from a signup burst',
  fastConfirmation: 'Email confirmed suspiciously fast',
  unconfirmedEmail: 'Email still unconfirmed after signup',
  inviteChain: 'Invited by a previously actioned account',
  // posts
  duplicatePosts: 'Duplicate posts',
  hashtagSpam: 'Excessive hashtag use',
  mentionSpam: 'Excessive mentions',
  paymentLink: 'Post has a payment/fundraising link',
  urlOnly: 'Posts contain only a URL',
  burstPosting: 'Burst posting',
  strangerReplies: 'Replies to strangers despite following nobody',
  // ip
  torExit: 'Signup IP is a Tor exit node',
  ipqsBot: 'IP associated with bot activity',
  ipqsIpFraudScore: 'IP fraud score',
  ipqsProxy: 'IP is a known proxy',
  ipqsVpn: 'IP is a known VPN',
  ipqsIpRecentAbuse: 'IP has recent abuse history',
  ipqsCountry: 'Signup IP country',
  sharedIp: 'IP shared across batch',
  sharedSubnet: 'IP subnet shared across batch',
  knownVpsHost: 'Signup IP belongs to a known VPS/hosting provider',
  mobileNetwork: 'Signup IP is a mobile network (good signal)',
  multipleIps: 'Account has used multiple IPs',
  multipleCountries: 'Account IPs span multiple countries',
  // cross-instance reach (SaaS layer)
  crossInviteExact: 'Invite request reused across instances',
  crossInviteSkeleton: 'Near-identical invite request across instances',
  crossDisplayName: 'Display name reused across instances',
  crossBio: 'Bio text reused across instances',
  crossProfileFields: 'Profile fields reused across instances',
  crossLinkDomain: 'Link domain reused across instances',
  crossUsername: 'Username reused across instances',
}

// Reverse lookup for views that only have the display label (stats panel).
const KEY_BY_LABEL = new Map(Object.entries(SIGNAL_LABELS).map(([key, label]) => [label, key]))
export function signalKeyForLabel(label: string): string | undefined {
  return KEY_BY_LABEL.get(label)
}

// The set of stable signal keys the scorers may emit. Deriving it from
// SIGNAL_LABELS ties every emitted key to a display label at compile
// time: a typo'd or renamed key in a scorer's sig(...) call becomes a
// type error, and every key is guaranteed to have a label (no raw-id
// fallback in the UI).
export type SignalKey = keyof typeof SIGNAL_LABELS

// Ordered rules mapping a legacy `scan_reasons` string to a stable machine
// key. Matching is by a variant-independent prefix (or substring, for
// reasons beginning with a variable count), so "No profile picture after
// 24+ hours" and "…after 20+ min" both resolve to 'noAvatar'. More specific
// rules come first. Used ONLY to backfill scan_signals for rows created
// before structured signals existed (migration 007); live scoring emits
// the key directly.
type LegacyRule = { test: (r: string) => boolean; key: SignalKey }
const pre = (p: string): ((r: string) => boolean) => (r) => r.startsWith(p)
const has = (s: string): ((r: string) => boolean) => (r) => r.includes(s)

const LEGACY_REASON_RULES: LegacyRule[] = [
  // cross-instance (distinguished from the core batch signals by "in the last")
  { test: (r) => r.includes('in the last') && r.startsWith('Identical invite request reused by'), key: 'crossInviteExact' },
  { test: (r) => r.includes('in the last') && r.startsWith('Near-identical invite request reused by'), key: 'crossInviteSkeleton' },
  { test: (r) => r.includes('in the last') && r.startsWith('Display name reused by'), key: 'crossDisplayName' },
  { test: (r) => r.includes('in the last') && r.startsWith('Bio text reused by'), key: 'crossBio' },
  { test: (r) => r.includes('in the last') && r.startsWith('Profile fields reused by'), key: 'crossProfileFields' },
  { test: (r) => r.includes('in the last') && r.startsWith('Profile links to '), key: 'crossLinkDomain' },
  { test: (r) => r.includes('in the last') && r.startsWith('Username reused by'), key: 'crossUsername' },
  // username
  { test: pre('Username ends with'), key: 'trailingDigits' },
  { test: pre('Username is >50% digits'), key: 'digitRatio' },
  { test: pre('Username has high digit ratio'), key: 'digitRatio' },
  { test: pre('Almost no vowels in username'), key: 'vowelRatio' },
  { test: pre('Very few vowels in username'), key: 'vowelRatio' },
  { test: pre('Username looks like a UUID'), key: 'hex' },
  { test: pre('Unusually long username'), key: 'length' },
  { test: pre('Long username'), key: 'length' },
  { test: pre('Username contains long consonant run'), key: 'consonantRun' },
  { test: pre('Username matches '), key: 'botPattern' },
  { test: pre('Username similar to '), key: 'similarUsername' },
  // email — the "Email domain has no …" rules must precede the generic subdomain rule
  { test: pre('Email alias/forwarding service'), key: 'disposableAlias' },
  { test: pre('Disposable email provider'), key: 'disposableLocal' },
  { test: pre('Email is a honeypot/spam trap'), key: 'ipqsHoneypot' },
  { test: pre('Email has very high spam trap score'), key: 'ipqsSpamTrap' },
  { test: pre('Email is a disposable address'), key: 'ipqsDisposable' },
  { test: pre('Email fraud score'), key: 'ipqsFraudScore' },
  { test: pre('Email has recent abuse history'), key: 'ipqsRecentAbuse' },
  { test: pre('Email found in data breach'), key: 'ipqsLeaked' },
  { test: pre('Suspicious email TLD'), key: 'suspiciousTld' },
  { test: pre('Uncommon email TLD'), key: 'uncommonTld' },
  { test: pre('Email domain is not a common email provider'), key: 'notCommonProvider' },
  { test: pre('Email domain has no MX records'), key: 'noMx' },
  { test: pre("Email domain's MX delegates"), key: 'mxDisposable' },
  { test: pre('Email found in Stop Forum Spam'), key: 'stopForumSpam' },
  { test: pre('Email has a Gravatar'), key: 'gravatar' },
  { test: pre('Email domain has no SPF record'), key: 'spfMissing' },
  { test: pre('Email domain SPF allows all senders'), key: 'spfPermissive' },
  { test: pre('Email domain has no DMARC policy'), key: 'dmarcMissing' },
  { test: pre('Email domain DMARC policy is p=none'), key: 'dmarcPolicyNone' },
  { test: pre('Email domain does not respond on HTTPS'), key: 'domainUnreachable' },
  { test: pre('Email domain contains numbers'), key: 'domainNumbers' },
  { test: pre('Email domain has '), key: 'subdomain' },
  { test: pre('Email local part contains'), key: 'localDigits' },
  { test: pre('Email local part has very few vowels'), key: 'localVowelRatio' },
  // account
  { test: pre('No profile picture'), key: 'noAvatar' },
  { test: pre('Avatar set within 1 min'), key: 'earlyAvatar' },
  { test: has('profile links added'), key: 'earlyLinks' },
  { test: pre('Empty bio'), key: 'emptyBio' },
  { test: pre('Bio added within 1 min'), key: 'earlyBio' },
  { test: pre('Bio looks like random characters'), key: 'bioRandomChars' },
  { test: pre('Bio contains long consonant run'), key: 'bioConsonantRun' },
  { test: pre('Bio language'), key: 'languageMismatch' },
  { test: pre('Account self-identifies as a bot'), key: 'botSelfReport' },
  { test: pre('No header/banner image'), key: 'noHeader' },
  { test: pre('Display name contains a URL'), key: 'displayNameUrl' },
  { test: pre('Display name is all-caps'), key: 'displayNameCaps' },
  { test: pre('Display name has excessive emoji'), key: 'displayNameEmoji' },
  { test: pre('Display name contains business entity suffix'), key: 'displayNameBusiness' },
  { test: pre('Display name shared with'), key: 'sharedDisplayName' },
  { test: pre('Profile fields contain payment'), key: 'fieldsPaymentLink' },
  { test: pre('Profile fields contain commercial'), key: 'fieldsCommercialLink' },
  { test: pre('Profile/post contains price/currency'), key: 'profilePrice' },
  { test: pre('Profile/post contains phone number'), key: 'profilePhone' },
  { test: pre('Profile/post contains commercial/business emoji'), key: 'profileBusinessEmoji' },
  { test: pre('Profile/post contains cross-platform promotion'), key: 'commercialPromo' },
  { test: has('invisible/zero-width'), key: 'invisibleChars' },
  { test: has('commercial keywords'), key: 'commercialKeyword' },
  { test: has('" keywords x'), key: 'customKeyword' },
  { test: pre('No display name set'), key: 'noDisplayName' },
  { test: pre('Zero posts'), key: 'noPosts' },
  // activity
  { test: pre('Following '), key: 'followingFast' },
  { test: pre('First account followed is the Bluesky bridge'), key: 'firstFollowBskyBridgy' },
  { test: pre('Account created in the middle of the night'), key: 'nightSignup' },
  { test: pre('Posted within'), key: 'earlyPost' },
  { test: pre('Very high post rate'), key: 'postRate' },
  { test: pre('High post rate'), key: 'postRate' },
  { test: has('posts within first hour of registration'), key: 'postRate' },
  { test: pre('No reason given on an approval-required signup'), key: 'inviteRequestEmpty' },
  { test: pre('Reason given on a signup with no reason field'), key: 'inviteRequestNoField' },
  { test: pre('Very short invite request text'), key: 'inviteRequestShort' },
  { test: pre('Short, low-effort invite request text'), key: 'inviteRequestTooShort' },
  { test: pre('Repeated characters in invite request'), key: 'inviteRequestRepeats' },
  { test: pre('Invite request text matches the username'), key: 'inviteRequestEqualsUsername' },
  { test: pre('Invite request contains'), key: 'inviteRequestPromoKeywords' },
  { test: pre('Identical invite request'), key: 'inviteRequestDuplicate' },
  { test: pre('Near-identical invite request'), key: 'inviteRequestNearDuplicate' },
  { test: pre('Reused invite request from a signup burst'), key: 'inviteRequestBurst' },
  { test: pre('Email confirmed within'), key: 'fastConfirmation' },
  { test: pre('Invited by previously actioned account'), key: 'inviteChain' },
  // posts
  { test: has('duplicate posts out of'), key: 'duplicatePosts' },
  { test: pre('Excessive hashtag use'), key: 'hashtagSpam' },
  { test: pre('High hashtag use'), key: 'hashtagSpam' },
  { test: pre('Excessive mentions'), key: 'mentionSpam' },
  { test: pre('High mention rate'), key: 'mentionSpam' },
  { test: pre('Post contains payment'), key: 'paymentLink' },
  { test: has('sampled posts contain only a URL'), key: 'urlOnly' },
  { test: has('posts sent within'), key: 'burstPosting' },
  // ip
  { test: pre('Signup IP is a known Tor exit node'), key: 'torExit' },
  { test: pre('IP is associated with bot activity'), key: 'ipqsBot' },
  { test: pre('IP fraud score'), key: 'ipqsIpFraudScore' },
  { test: pre('IP is a known proxy'), key: 'ipqsProxy' },
  { test: pre('IP is a known VPN'), key: 'ipqsVpn' },
  { test: pre('IP has recent abuse history'), key: 'ipqsIpRecentAbuse' },
  { test: pre('Signup IP country'), key: 'ipqsCountry' },
  { test: pre('IP shared with'), key: 'sharedIp' },
]

// Resolve a legacy human `scan_reasons` string to its machine key + score, so
// backfilled historical rows live in the SAME key space as newly-scored rows
// (migration 007). Falls back to the score-and-tail-stripped reason text when no
// rule matches (e.g. the rare "Action skipped …" note), which still groups
// sensibly. Only used by the one-time backfill.
export function reasonToLegacySignal(reason: string): { key: string; score: number } {
  const m = reason.match(/\(([+-])(\d+)\)(?!.*\([+-]\d+\))/)
  const score = m ? (m[1] === '-' ? -Number(m[2]) : Number(m[2])) : 0

  const rule = LEGACY_REASON_RULES.find((r) => r.test(reason))
  if (rule) return { key: rule.key, score }

  // Fallback: strip the trailing " (+N)" score and the variable ": <tail>".
  let base = reason
  const scoreIdx = base.indexOf(' (+')
  if (scoreIdx > 0) base = base.slice(0, scoreIdx)
  const colonIdx = base.indexOf(': ')
  if (colonIdx > 0) base = base.slice(0, colonIdx)
  return { key: base.trim(), score }
}
