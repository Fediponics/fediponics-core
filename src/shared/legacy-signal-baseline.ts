// The scanner signal defaults every instance followed before per-instance
// baselines existed (schema version 22). Migration 023 gives them to existing
// instances, and a missing or corrupt baseline reads as them. Never edit:
// a signal added here would turn on for instances that never had it.
export const LEGACY_SIGNAL_BASELINE: Record<string, Record<string, object>> = {
  username_signals: {
    trailingDigits: { enabled: true, score: 25 }, digitRatio: { enabled: true, score: 20 }, vowelRatio: { enabled: true, score: 25 },
    hex: { enabled: true, score: 30 }, length: { enabled: true, score: 12 }, consonantRun: { enabled: true, score: 18 },
    botPattern: { enabled: true, score: 20 },
  },
  email_signals: {
    disposableLocal: { enabled: true, score: 45 }, disposableAlt: { enabled: false, score: 45 }, disposableCustom: { enabled: false, score: 45 },
    disposableAlias: { enabled: false, score: 10 }, notCommonProvider: { enabled: true, score: 3 }, noMx: { enabled: true, score: 10 },
    mxDisposable: { enabled: true, score: 45 }, stopForumSpam: { enabled: false, score: 100, useBlacklist: false, hashEmail: true },
    gravatar: { enabled: false, score: 10 }, spfMissing: { enabled: true, score: 10 }, spfPermissive: { enabled: true, score: 20 },
    dmarcMissing: { enabled: true, score: 3 }, dmarcPolicyNone: { enabled: true, score: 5 }, domainUnreachable: { enabled: true, score: 3 },
    domainNumbers: { enabled: true, score: 10 }, localDigits: { enabled: true, score: 15 }, localVowelRatio: { enabled: true, score: 12 },
  },
  account_signals: {
    earlyAvatar: { enabled: true, score: 10 }, earlyLinks: { enabled: true, score: 12 }, earlyBio: { enabled: true, score: 8 },
    bioRandomChars: { enabled: true, score: 15 }, bioConsonantRun: { enabled: true, score: 10 }, botSelfReport: { enabled: true, score: 15 },
    displayNameUrl: { enabled: true, score: 12 }, displayNameCaps: { enabled: true, score: 8 }, displayNameEmoji: { enabled: true, score: 8 },
    displayNameBusiness: { enabled: true, score: 15 }, sharedDisplayName: { enabled: true, score: 30 }, noDisplayName: { enabled: true, score: 5 },
    profilePrice: { enabled: true, score: 12 }, profilePhone: { enabled: true, score: 12 }, profileBusinessEmoji: { enabled: true, score: 10 },
    bioContactInfo: { enabled: true, score: 25 }, languageMismatch: { enabled: true, score: 30 }, commercialPromo: { enabled: true, score: 45 },
    profilePaymentLink: { enabled: false, score: 20 }, invisibleChars: { enabled: true, score: 25 },
  },
  activity_signals: {
    followingFast: { enabled: true, score: 50 }, earlyPost: { enabled: true, score: 25 }, postRate: { enabled: true, score: 35 },
    fastConfirmation: { enabled: true, score: 25 }, inviteRequestShort: { enabled: true, score: 10 }, inviteRequestTooShort: { enabled: true, score: 25 },
    inviteRequestEmpty: { enabled: true, score: 30 }, inviteRequestPromoKeywords: { enabled: true, score: 25 },
    inviteRequestRepeats: { enabled: true, score: 10 }, inviteRequestEqualsUsername: { enabled: true, score: 20 },
    inviteRequestDuplicate: { enabled: true, score: 50 }, inviteRequestNearDuplicate: { enabled: true, score: 30 },
    inviteRequestBurst: { enabled: true, score: 15 }, firstFollowBskyBridgy: { enabled: true, score: 40 },
  },
  post_signals: {
    duplicatePosts: { enabled: true, score: 25 }, hashtagSpam: { enabled: true, score: 25 }, mentionSpam: { enabled: true, score: 25 },
    paymentLink: { enabled: true, score: 25 }, urlOnly: { enabled: true, score: 20 }, burstPosting: { enabled: true, score: 25 },
    strangerReplies: { enabled: true, score: 20 },
  },
  ip_signals: {
    torExit: { enabled: false, score: 35 }, sharedIp: { enabled: true, score: 30 }, knownVpsHost: { enabled: false, score: 25 },
    mobileNetwork: { enabled: false, score: 15 },
  },
  ipqs_email_signals: {
    honeypot: { enabled: false, score: 50 }, spamTrap: { enabled: false, score: 40 }, disposable: { enabled: false, score: 35 },
    fraudScore: { enabled: true, bands: [{ threshold: 85, score: 35 }, { threshold: 75, score: 20 }, { threshold: 60, score: 10 }] },
    recentAbuse: { enabled: false, score: 20 }, leaked: { enabled: false, score: 2 },
  },
  ipqs_ip_signals: {
    bot: { enabled: false, score: 35 },
    fraudScore: { enabled: true, bands: [{ threshold: 85, score: 30 }, { threshold: 75, score: 15 }] },
    proxy: { enabled: false, score: 15 }, vpn: { enabled: false, score: 10 }, recentAbuse: { enabled: false, score: 15 },
    country: { enabled: false, entries: [], defaultScore: null },
  },
  misc_signals: {
    suspiciousTlds: { enabled: true, score: 30 }, commonTlds: { enabled: true, score: 30 }, subdomain: { enabled: true, score: 25 },
    nightSignup: { enabled: true, score: 35 }, languageCheck: { enabled: true, score: 30 }, homoglyphMatching: { enabled: true },
    noAvatar: { enabled: false, score: 10 }, emptyBio: { enabled: false, score: 8 }, noHeader: { enabled: false, score: 5 },
    noPosts: { enabled: false, score: 5 }, paymentDomains: { enabled: true, score: 20 }, commercialDomains: { enabled: true, score: 8 },
    inviteChain: { enabled: true, score: 20 },
    unconfirmedEmail: { enabled: false, bands: [{ hours: 48, score: 15 }] },
    decorativeScript: {
      enabled: true,
      bands: [{ threshold: 90, score: 16 }, { threshold: 70, score: 12 }, { threshold: 50, score: 8 }, { threshold: 30, score: 4 }],
    },
    domainAge: { enabled: false, bands: [{ days: 30, score: 25 }, { days: 180, score: 10 }] },
    multipleIps: { enabled: false, bands: [{ count: 4, withinHours: 1, score: 25 }, { count: 6, withinHours: 24, score: 20 }, { count: 10, score: 10 }] },
    multipleCountries: { enabled: false, bands: [{ count: 3, withinHours: 24, score: 30 }, { count: 2, withinHours: 6, score: 20 }, { count: 4, score: 15 }] },
    mxCustomProviders: { enabled: false, entries: [] },
  },
}
