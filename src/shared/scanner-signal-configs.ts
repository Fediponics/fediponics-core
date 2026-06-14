export interface SignalCheck {
  enabled: boolean
  score: number
}

export interface StopForumSpamSignalCheck extends SignalCheck {
  useBlacklist: boolean  // when true, include frequency=255 auto-blacklist results
}

export interface UsernameSignalsConfig {
  trailingDigits: SignalCheck // 6+ digits at end (score), 4+ (×0.72), 2+ (×0.32)
  digitRatio: SignalCheck     // >50% digits (score), >35% (×0.5)
  vowelRatio: SignalCheck     // <10% vowels (score), <20% (×0.48)
  hex: SignalCheck            // looks like UUID/hex
  length: SignalCheck         // >24 chars (score), >18 (×0.5)
  consonantRun: SignalCheck   // 5+ consonants in a row
  botPattern: SignalCheck     // FirstName_LastName or Name+NNxx templates
}

export interface EmailSignalsConfig {
  disposableLocal: SignalCheck      // local disposable domain list
  notCommonProvider: SignalCheck    // not a well-known email provider
  noMx: SignalCheck                 // domain has no MX records
  mxDisposable: SignalCheck         // MX delegates to a disposable provider
  stopForumSpam: StopForumSpamSignalCheck  // found in Stop Forum Spam database
  gravatar: SignalCheck             // has Gravatar (negative/good signal — subtracted)
  spfMissing: SignalCheck           // domain has no SPF record
  spfPermissive: SignalCheck        // SPF allows all senders (+all / ?all)
  dmarcMissing: SignalCheck         // domain has no DMARC policy
  dmarcPolicyNone: SignalCheck            // DMARC p=none (monitoring only)
  domainUnreachable: SignalCheck    // domain doesn't respond on HTTPS
  domainNumbers: SignalCheck        // domain base has 2+ consecutive digits
  localDigits: SignalCheck          // local part: 6+ (score), 4+ (×0.67), 2+ (×0.33)
  localVowelRatio: SignalCheck      // local part has <10% vowels
}

export interface AccountSignalsConfig {
  earlyAvatar: SignalCheck          // avatar set within 1 min of creation
  earlyLinks: SignalCheck           // profile links added within 1 min (score per link; 4 min = ×0.42)
  earlyBio: SignalCheck             // bio added within 1 min
  bioRandomChars: SignalCheck       // bio has <10% vowels (looks random)
  bioConsonantRun: SignalCheck      // bio has 6+ consonant run
  botSelfReport: SignalCheck        // account self-identifies as a bot
  displayNameUrl: SignalCheck        // display name contains a URL
  displayNameCaps: SignalCheck       // display name is all-caps
  displayNameEmoji: SignalCheck      // display name has 5+ emoji
  displayNameBusiness: SignalCheck   // display name has entity suffix (Ltd, LLC, GmbH…)
  sharedDisplayName: SignalCheck     // same display name as others in batch — 2 accounts: ×0.5, 3+: full score
  noDisplayName: SignalCheck         // no display name set
  profilePrice: SignalCheck         // profile/post contains price/currency pattern
  profilePhone: SignalCheck         // profile/post contains phone number
  profileBusinessEmoji: SignalCheck // profile/post contains business/commerce emoji
  languageMismatch: SignalCheck     // bio language doesn't match instance language
  commercialPromo: SignalCheck      // bio/post contains cross-platform promo link (Shopify, etc.)
  invisibleChars: SignalCheck       // bio/display name/post contains zero-width or bidi-override chars
}

export interface ActivitySignalsConfig {
  followingFast: SignalCheck       // >=40 follows in 1h (score), >300 in 24h (×0.75)
  earlyPost: SignalCheck           // first post <2 min (score), <10 min (×0.48)
  postRate: SignalCheck            // >10 posts in first hour (score), >10/hr (×0.71), >3/hr (×0.34)
  fastConfirmation: SignalCheck    // confirmed <5s (score), <15s (×0.48), <30s (×0.24), <60s (×0.08)
  inviteRequestShort: SignalCheck  // invite request text <10 chars
  inviteRequestRepeats: SignalCheck // repeated characters in invite request
  inviteRequestEqualsUsername: SignalCheck // invite request text matches the username (low-effort signup)
  firstFollowBskyBridgy: SignalCheck // first account followed is @bsky.brid.gy@bsky.brid.gy (Bluesky bridge)
}

export interface PostSignalsConfig {
  duplicatePosts: SignalCheck   // >50% of sampled posts are duplicates
  hashtagSpam: SignalCheck      // avg >10 tags/post (score), >5 (×0.48)
  mentionSpam: SignalCheck      // avg >5 mentions/post (score), >2 (×0.48)
  paymentLink: SignalCheck      // post contains payment platform link
  urlOnly: SignalCheck          // >70% of posts contain only a URL
  burstPosting: SignalCheck     // 5+ posts in <2 min (score), <10 min (×0.48)
}

export interface IpSignalsConfig {
  torExit: SignalCheck  // signup IP is a known Tor exit node
  sharedIp: SignalCheck // IP shared with N others in batch — score scales by count: 2→×0.17, 3→×0.5, 4→×1, 5→×1.67, 6→×2.33, 7+→×2.67 (cap)
}

export const DEFAULT_USERNAME_SIGNALS: UsernameSignalsConfig = {
  trailingDigits: { enabled: true, score: 25 },
  digitRatio: { enabled: true, score: 20 },
  vowelRatio: { enabled: true, score: 25 },
  hex: { enabled: true, score: 30 },
  length: { enabled: true, score: 12 },
  consonantRun: { enabled: true, score: 18 },
  botPattern: { enabled: true, score: 20 },
}

export const DEFAULT_EMAIL_SIGNALS: EmailSignalsConfig = {
  disposableLocal: { enabled: true, score: 45 },
  notCommonProvider: { enabled: true, score: 3 },
  noMx: { enabled: true, score: 10 },
  mxDisposable: { enabled: true, score: 45 },
  stopForumSpam: { enabled: true, score: 100, useBlacklist: false },
  gravatar: { enabled: true, score: 10 },
  spfMissing: { enabled: true, score: 10 },
  spfPermissive: { enabled: true, score: 20 },
  dmarcMissing: { enabled: true, score: 3 },
  dmarcPolicyNone: { enabled: true, score: 5 },
  domainUnreachable: { enabled: true, score: 3 },
  domainNumbers: { enabled: true, score: 10 },
  localDigits: { enabled: true, score: 15 },
  localVowelRatio: { enabled: true, score: 12 },
}

export const DEFAULT_ACCOUNT_SIGNALS: AccountSignalsConfig = {
  earlyAvatar: { enabled: true, score: 10 },
  earlyLinks: { enabled: true, score: 12 },
  earlyBio: { enabled: true, score: 8 },
  bioRandomChars: { enabled: true, score: 15 },
  bioConsonantRun: { enabled: true, score: 10 },
  botSelfReport: { enabled: true, score: 15 },
  displayNameUrl: { enabled: true, score: 12 },
  displayNameCaps: { enabled: true, score: 8 },
  displayNameEmoji: { enabled: true, score: 8 },
  displayNameBusiness: { enabled: true, score: 15 },
  sharedDisplayName: { enabled: true, score: 30 },
  noDisplayName: { enabled: true, score: 5 },
  profilePrice: { enabled: true, score: 12 },
  profilePhone: { enabled: true, score: 12 },
  profileBusinessEmoji: { enabled: true, score: 10 },
  languageMismatch: { enabled: true, score: 30 },
  commercialPromo: { enabled: true, score: 45 },
  invisibleChars: { enabled: true, score: 25 },
}

export const DEFAULT_ACTIVITY_SIGNALS: ActivitySignalsConfig = {
  followingFast: { enabled: true, score: 50 },
  earlyPost: { enabled: true, score: 25 },
  postRate: { enabled: true, score: 35 },
  fastConfirmation: { enabled: true, score: 25 },
  inviteRequestShort: { enabled: true, score: 10 },
  inviteRequestRepeats: { enabled: true, score: 10 },
  inviteRequestEqualsUsername: { enabled: true, score: 20 },
  firstFollowBskyBridgy: { enabled: true, score: 40 },
}

export const DEFAULT_POST_SIGNALS: PostSignalsConfig = {
  duplicatePosts: { enabled: true, score: 25 },
  hashtagSpam: { enabled: true, score: 25 },
  mentionSpam: { enabled: true, score: 25 },
  paymentLink: { enabled: true, score: 25 },
  urlOnly: { enabled: true, score: 20 },
  burstPosting: { enabled: true, score: 25 },
}

export const DEFAULT_IP_SIGNALS: IpSignalsConfig = {
  torExit: { enabled: true, score: 35 },
  sharedIp: { enabled: true, score: 30 },
}
