import { describe, it, expect } from 'vitest'
import { scoreAccountSignals, buildInviteRequestBatch, cleanHtml, type RegistrationMode } from './scanner-scoring-account.js'
import { DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS } from '../shared/scanner-signal-configs.js'
import type { AccountSignalsConfig, ActivitySignalsConfig } from '../shared/scanner-signal-configs.js'
import type { AdminAccount } from './scanner-types.js'

const THIRTY_MIN_AGO = new Date(Date.now() - 30 * 60 * 1000).toISOString()

function makeAccount(displayName: string): AdminAccount {
  return {
    id: '1', username: 'alice', domain: null, email: 'alice@gmail.com',
    created_at: THIRTY_MIN_AGO, ip: '1.2.3.4',
    ips: [{ ip: '1.2.3.4', used_at: THIRTY_MIN_AGO }],
    confirmed: true, suspended: false, silenced: false, disabled: false,
    approved: true, invite_request: null, invited_by_account: null,
    account: {
      display_name: displayName, note: 'Hello', avatar: 'https://example.com/av.jpg',
      header: 'https://example.com/hd.jpg', bot: false, fields: [],
      followers_count: 1, following_count: 1, statuses_count: 1,
      created_at: THIRTY_MIN_AGO, last_status_at: null,
    },
  }
}

// Only sharedDisplayName enabled; everything else off to isolate the signal.
const onlySharedDn: AccountSignalsConfig = Object.fromEntries(
  Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
) as unknown as AccountSignalsConfig
onlySharedDn.sharedDisplayName = { enabled: true, score: 30 }

function run(displayName: string, seenDisplayNames: Map<string, number>, accountSignalConfig = onlySharedDn) {
  return scoreAccountSignals({
    account: makeAccount(displayName),
    posts: [], instanceLanguage: null, timezone: null, opts: {},
    accountSignalConfig,
    activitySignalConfig: Object.fromEntries(
      Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
    ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS,
    postSignalConfig: Object.fromEntries(
      Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
    ) as unknown as typeof DEFAULT_POST_SIGNALS,
    firstFollowing: null,
    seenDisplayNames,
  })
}

// All account signals off; decorativeScript is a misc signal threaded via opts.
// Bands are passed descending by threshold, as buildScoringOptions sorts them.
const noAccountSignals: AccountSignalsConfig = Object.fromEntries(
  Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
) as unknown as AccountSignalsConfig
const DECORATIVE_BANDS = [
  { threshold: 90, score: 16 },
  { threshold: 70, score: 12 },
  { threshold: 50, score: 8 },
  { threshold: 30, score: 4 },
]

function runDecorative(displayName: string, note: string, enabled = true) {
  const account = makeAccount(displayName)
  account.account.note = note
  return scoreAccountSignals({
    account, posts: [], instanceLanguage: null, timezone: null,
    opts: { decorativeScript: { enabled, bands: DECORATIVE_BANDS } },
    accountSignalConfig: noAccountSignals,
    activitySignalConfig: Object.fromEntries(
      Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
    ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS,
    postSignalConfig: Object.fromEntries(
      Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
    ) as unknown as typeof DEFAULT_POST_SIGNALS,
    firstFollowing: null,
    seenDisplayNames: new Map(),
  })
}

describe('scoreAccountSignals — decorativeScript', () => {
  it('scores the top tier for a fully decorative display name', () => {
    const { score, reasons } = runDecorative('𝗙𝗔𝗡𝗖𝗬 𝗕𝗢𝗧', 'Hello there friends')
    expect(score).toBe(16) // 100% -> 90%+ tier
    expect(reasons[0]).toMatch(/Display name is 100% decorative.*\(\+16\)/)
  })

  it('scores the top tier for a fully small-caps bio', () => {
    const { score, reasons } = runDecorative('Alice', 'ᴄʜᴇᴀᴘ ᴅᴇᴀʟꜱ ᴄʟɪᴄᴋ ʜᴇʀᴇ ɴᴏᴡ')
    expect(score).toBe(16)
    expect(reasons[0]).toMatch(/Bio\/posts is \d+% decorative/)
  })

  it('scores a lower tier for a partially decorative display name', () => {
    // "AB 𝗖𝗗𝗘" = 2 plain + 3 decorative = 60% -> 50%+ tier
    const { score, reasons } = runDecorative('AB 𝗖𝗗𝗘', 'Just a normal person here')
    expect(score).toBe(8)
    expect(reasons[0]).toMatch(/Display name is 60% decorative.*\(\+8\)/)
  })

  it('does not score below the minimum letter count', () => {
    // 3 decorative letters is under DECORATIVE_MIN_LETTERS (4)
    expect(runDecorative('𝗔𝗕𝗖', 'hi').score).toBe(0)
  })

  it('does not score when disabled', () => {
    expect(runDecorative('𝗙𝗔𝗡𝗖𝗬 𝗕𝗢𝗧', 'plain bio', false).score).toBe(0)
  })

  it('does not flag a normal display name and bio', () => {
    expect(runDecorative('Alice Smith', 'Just a normal person here').score).toBe(0)
  })

  it('does not flag a native non-Latin (Cyrillic) bio', () => {
    expect(runDecorative('Алиса', 'Привет мир как дела сегодня').score).toBe(0)
  })

  it('scores a decorative signup reason as its own segment', () => {
    const account = makeAccount('Alice')
    account.account.note = 'Just a normal person here'
    account.invite_request = '𝓘 𝔀𝓪𝓷𝓽 𝓽𝓸 𝓳𝓸𝓲𝓷'
    const { score, reasons } = scoreAccountSignals({
      account, posts: [], instanceLanguage: null, timezone: null,
      opts: { decorativeScript: { enabled: true, bands: DECORATIVE_BANDS } },
      accountSignalConfig: noAccountSignals,
      activitySignalConfig: Object.fromEntries(
        Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
      ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS,
      postSignalConfig: Object.fromEntries(
        Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
      ) as unknown as typeof DEFAULT_POST_SIGNALS,
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
    expect(score).toBe(16)
    expect(reasons[0]).toMatch(/Reason to join is \d+% decorative.*\(\+16\)/)
  })
})

describe('scoreAccountSignals — signup reason coverage', () => {
  const offActivity = () => Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const offPost = () => Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS

  function scoreWith(overrides: {
    invite_request?: string | null
    note?: string
    accountSignalConfig?: AccountSignalsConfig
    opts?: Parameters<typeof scoreAccountSignals>[0]['opts']
    instanceLanguage?: string | null
  }) {
    const account = makeAccount('Alice')
    account.account.note = overrides.note ?? 'Just a normal person here'
    account.invite_request = overrides.invite_request ?? null
    // Misc signals (noAvatar/emptyBio/…) and the default commercial keyword lists
    // are on unless disabled; turn them off so each test isolates one signal.
    const baseOpts = {
      noAvatar: { enabled: false, score: 0 },
      noHeader: { enabled: false, score: 0 },
      emptyBio: { enabled: false, score: 0 },
      noPosts: { enabled: false, score: 0 },
      nightSignup: { enabled: false, score: 0 },
      commercialKeywordLists: [],
    }
    return scoreAccountSignals({
      account, posts: [], instanceLanguage: overrides.instanceLanguage ?? null, timezone: null,
      opts: { ...baseOpts, ...(overrides.opts ?? {}) },
      accountSignalConfig: overrides.accountSignalConfig ?? noAccountSignals,
      activitySignalConfig: offActivity(),
      postSignalConfig: offPost(),
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it('scores profilePrice when the price is only in the signup reason', () => {
    const cfg = { ...noAccountSignals, profilePrice: { enabled: true, score: 10 } }
    const { score, reasons } = scoreWith({ invite_request: 'I sell handbags for $50 each', accountSignalConfig: cfg })
    expect(score).toBe(10)
    expect(reasons[0]).toMatch(/price\/currency/)
  })

  it('scores invisibleChars when zero-width chars are only in the reason', () => {
    const cfg = { ...noAccountSignals, invisibleChars: { enabled: true, score: 20 } }
    const { score, reasons } = scoreWith({ invite_request: 'let me​in please', accountSignalConfig: cfg })
    expect(score).toBe(20)
    expect(reasons[0]).toMatch(/invisible\/zero-width/)
  })

  it('scores invisibleChars when zero-width chars are only in a profile field', () => {
    const account = makeAccount('Alice')
    account.account.fields = [{ name: 'Web', value: 'buy​now', verified_at: null }]
    const { score, reasons } = scoreAccountSignals({
      account, posts: [], instanceLanguage: null, timezone: null,
      opts: { commercialKeywordLists: [] },
      accountSignalConfig: { ...noAccountSignals, invisibleChars: { enabled: true, score: 20 } },
      activitySignalConfig: offActivity(),
      postSignalConfig: offPost(),
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
    expect(score).toBe(20)
    expect(reasons[0]).toMatch(/invisible\/zero-width/)
  })

  it('scores profilePrice when the price is only in a profile field', () => {
    const account = makeAccount('Alice')
    account.account.fields = [{ name: 'Rate', value: '$99 per session', verified_at: null }]
    const { score, reasons } = scoreAccountSignals({
      account, posts: [], instanceLanguage: null, timezone: null,
      opts: { commercialKeywordLists: [] },
      accountSignalConfig: { ...noAccountSignals, profilePrice: { enabled: true, score: 10 } },
      activitySignalConfig: offActivity(),
      postSignalConfig: offPost(),
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
    expect(score).toBe(10)
    expect(reasons[0]).toMatch(/price\/currency/)
  })

  it('scores a commercial keyword list match found only in a profile field', () => {
    const account = makeAccount('Alice')
    account.account.fields = [{ name: 'Shop', value: 'cheap bitcoin deals', verified_at: null }]
    const { score, reasons } = scoreAccountSignals({
      account, posts: [], instanceLanguage: null, timezone: null,
      opts: { commercialKeywordLists: [{ code: 'en', label: 'English', enabled: true, score: 12, custom: ['bitcoin'] }] },
      accountSignalConfig: noAccountSignals,
      activitySignalConfig: offActivity(),
      postSignalConfig: offPost(),
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
    expect(score).toBe(12)
    expect(reasons[0]).toMatch(/commercial keywords/)
  })

  it('scores a custom keyword group that targets only the signup reason', () => {
    const { score, reasons } = scoreWith({
      invite_request: 'I want to join to promote my casino',
      opts: { customKeywordGroups: [{ id: 'g', label: 'Gambling', enabled: true, score: 12, words: ['casino'], targets: { displayName: false, bio: false, posts: false, inviteRequest: true } }] },
    })
    expect(score).toBe(12)
    expect(reasons[0]).toMatch(/"Gambling" keywords/)
  })

  it('subtracts a negative custom keyword group score per match', () => {
    const { score, reasons } = scoreWith({
      invite_request: 'I want to join to promote my casino',
      opts: { customKeywordGroups: [{ id: 'g', label: 'Trusted', enabled: true, score: -1000, words: ['casino'], targets: { displayName: false, bio: false, posts: false, inviteRequest: true } }] },
    })
    expect(score).toBe(-1000)
    expect(reasons[0]).toMatch(/"Trusted" keywords x1: casino \(-1000\)$/)
  })

  it('does not scan the reason when the group does not target it', () => {
    const { score } = scoreWith({
      invite_request: 'I want to join to promote my casino',
      opts: { customKeywordGroups: [{ id: 'g', label: 'Gambling', enabled: true, score: 12, words: ['casino'], targets: { displayName: true, bio: true, posts: true } }] },
    })
    expect(score).toBe(0)
  })

  it('scores a custom keyword group that targets only the profile fields', () => {
    const account = makeAccount('Alice')
    account.account.fields = [{ name: 'Shop', value: 'my casino store', verified_at: null }]
    const { score, reasons } = scoreAccountSignals({
      account, posts: [], instanceLanguage: null, timezone: null,
      opts: { commercialKeywordLists: [], customKeywordGroups: [{ id: 'g', label: 'Gambling', enabled: true, score: 12, words: ['casino'], targets: { displayName: false, bio: false, posts: false, fields: true } }] },
      accountSignalConfig: noAccountSignals,
      activitySignalConfig: offActivity(),
      postSignalConfig: offPost(),
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
    expect(score).toBe(12)
    expect(reasons[0]).toMatch(/"Gambling" keywords/)
  })

  it('does not scan the profile fields when the group does not target them', () => {
    const account = makeAccount('Alice')
    account.account.fields = [{ name: 'Shop', value: 'my casino store', verified_at: null }]
    const { score } = scoreAccountSignals({
      account, posts: [], instanceLanguage: null, timezone: null,
      opts: { commercialKeywordLists: [], customKeywordGroups: [{ id: 'g', label: 'Gambling', enabled: true, score: 12, words: ['casino'], targets: { displayName: true, bio: true, posts: true } }] },
      accountSignalConfig: noAccountSignals,
      activitySignalConfig: offActivity(),
      postSignalConfig: offPost(),
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
    expect(score).toBe(0)
  })

  it('flags a language mismatch on the reason even when the bio is empty', () => {
    const cfg = { ...noAccountSignals, languageMismatch: { enabled: true, score: 20 } }
    const { score, reasons } = scoreWith({
      note: '',
      instanceLanguage: 'en',
      accountSignalConfig: cfg,
      invite_request: 'Je voudrais rejoindre cette instance parce que j aime beaucoup la communaute francophone et les discussions qui se deroulent ici merci',
    })
    expect(score).toBe(20)
    expect(reasons[0]).toMatch(/Bio\/reason language \(fr\)/)
  })
})

describe('scoreAccountSignals — sharedDisplayName', () => {
  it('scores 0 for a unique display name (count=1)', () => {
    const seen = new Map([['alice', 1]])
    expect(run('Alice', seen).score).toBe(0)
  })

  it('scores ×0.5 when shared with one other account (count=2)', () => {
    const seen = new Map([['alice', 2]])
    const { score, reasons } = run('Alice', seen)
    expect(score).toBe(15)
    expect(reasons[0]).toMatch(/shared with another account/)
    expect(reasons[0]).toMatch(/"Alice"/)
  })

  it('scores full when shared with two or more other accounts (count=3)', () => {
    const seen = new Map([['alice', 3]])
    const { score, reasons } = run('Alice', seen)
    expect(score).toBe(30)
    expect(reasons[0]).toMatch(/shared with 2 other accounts/)
  })

  it('scores full for count=4+', () => {
    expect(run('Alice', new Map([['alice', 4]])).score).toBe(30)
    expect(run('Alice', new Map([['alice', 10]])).score).toBe(30)
  })

  it('scores by match tiers, counting the other accounts', () => {
    const config: AccountSignalsConfig = { ...onlySharedDn, sharedDisplayName: { enabled: true, score: 40, matchTiers: [{ count: 3, score: 40 }] } }
    expect(run('Alice', new Map([['alice', 3]]), config).score).toBe(0)
    expect(run('Alice', new Map([['alice', 4]]), config).score).toBe(40)
  })

  it('matches case-insensitively', () => {
    const seen = new Map([['alice', 2]])
    expect(run('ALICE', seen).score).toBe(15)
    expect(run('alice', seen).score).toBe(15)
  })

  it('skips accounts with no display name', () => {
    const seen = new Map([['', 5]])
    expect(run('', seen).score).toBe(0)
  })

  it('skips when the signal is disabled', () => {
    const config: AccountSignalsConfig = { ...onlySharedDn, sharedDisplayName: { enabled: false, score: 30 } }
    const result = scoreAccountSignals({
      account: makeAccount('Alice'), posts: [], instanceLanguage: null, timezone: null, opts: {},
      accountSignalConfig: config,
      activitySignalConfig: Object.fromEntries(
        Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
      ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS,
      postSignalConfig: Object.fromEntries(
        Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
      ) as unknown as typeof DEFAULT_POST_SIGNALS,
      firstFollowing: null,
      seenDisplayNames: new Map([['alice', 5]]),
    })
    expect(result.score).toBe(0)
  })
})

describe('cleanHtml', () => {
  it('returns empty string for null', () => { expect(cleanHtml(null)).toBe('') })
  it('returns empty string for undefined', () => { expect(cleanHtml(undefined)).toBe('') })
  it('returns empty string for empty string', () => { expect(cleanHtml('')).toBe('') })

  it('converts <br> to a space', () => {
    expect(cleanHtml('line1<br>line2')).toBe('line1 line2')
  })

  it('converts <br /> to a space', () => {
    expect(cleanHtml('line1<br />line2')).toBe('line1 line2')
  })

  it('converts </p> to a space (paragraph break)', () => {
    expect(cleanHtml('<p>para1</p><p>para2</p>')).toBe('para1 para2')
  })

  it('strips arbitrary HTML tags', () => {
    expect(cleanHtml('<strong>bold</strong> and <em>italic</em>')).toBe('bold and italic')
  })

  it('returns empty string when the entire content is a single mention', () => {
    expect(cleanHtml('@alice')).toBe('')
  })

  it('strips @mention at the start of a string', () => {
    expect(cleanHtml('@alice hello')).toBe('hello')
  })

  it('strips @mention after whitespace', () => {
    expect(cleanHtml('hello @alice')).toBe('hello')
  })

  it('strips @mention with a server part (@user@domain)', () => {
    expect(cleanHtml('@alice@mastodon.social hello')).toBe('hello')
  })

  it('preserves an email address (word char immediately before @)', () => {
    expect(cleanHtml('contact user@example.com for info')).toBe('contact user@example.com for info')
  })

  it('decodes &amp;', () => {
    expect(cleanHtml('cats &amp; dogs')).toBe('cats & dogs')
  })

  it('decodes &lt; and &gt;', () => {
    expect(cleanHtml('a &lt; b &gt; c')).toBe('a < b > c')
  })

  it('decodes &quot;', () => {
    expect(cleanHtml('say &quot;hello&quot;')).toBe('say "hello"')
  })

  it('decodes &nbsp; to a space', () => {
    expect(cleanHtml('a&nbsp;b')).toBe('a b')
  })

  it('passes unknown HTML entities through unchanged', () => {
    expect(cleanHtml('&unknown;')).toBe('&unknown;')
  })

  it('collapses multiple spaces into one', () => {
    expect(cleanHtml('a   b')).toBe('a b')
  })

  it('trims leading and trailing whitespace', () => {
    expect(cleanHtml('  hello  ')).toBe('hello')
  })
})

describe('scoreAccountSignals — burstPosting', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS

  const BURST_SCORE = 50

  function makePosts(count: number, spanMs: number) {
    if (count < 2) throw new Error('makePosts requires count >= 2 to produce a meaningful time span')
    const now = Date.now()
    return Array.from({ length: count }, (_, i) => ({
      content: 'hello',
      tags: [],
      mentions: [],
      reblog: null,
      language: null,
      in_reply_to_id: null,
      in_reply_to_account_id: null,
      created_at: new Date(now + (i / (count - 1)) * spanMs).toISOString(),
    }))
  }

  function runBurst(posts: ReturnType<typeof makePosts>) {
    return scoreAccountSignals({
      account: makeAccount('Tester'),
      posts,
      instanceLanguage: null,
      timezone: null,
      opts: {},
      accountSignalConfig: allOffAccount,
      activitySignalConfig: allOffActivity,
      postSignalConfig: { ...allOffPost, burstPosting: { enabled: true, score: BURST_SCORE } },
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it('awards full score for posts spread within < 2 minutes', () => {
    const posts = makePosts(5, 60_000) // 1 minute span
    const { score, reasons } = runBurst(posts)
    expect(score).toBe(BURST_SCORE)
    expect(reasons.some(r => r.includes('burst posting'))).toBe(true)
  })

  it('awards 48% score for posts spread within 2–10 minutes', () => {
    const posts = makePosts(5, 5 * 60_000) // 5 minute span
    const { score, reasons } = runBurst(posts)
    expect(score).toBe(Math.round(BURST_SCORE * 0.48))
    expect(reasons.some(r => r.includes('min'))).toBe(true)
  })

  it('awards no score when posts span more than 10 minutes', () => {
    const posts = makePosts(5, 15 * 60_000) // 15 minute span
    expect(runBurst(posts).score).toBe(0)
  })

  it('skips the check when fewer than 5 posts', () => {
    const posts = makePosts(4, 30_000)
    expect(runBurst(posts).score).toBe(0)
  })
})

describe('scoreAccountSignals — duplicatePosts (small sample)', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS

  const DUP_SCORE = 25

  function makeContentPosts(contents: string[]) {
    const now = Date.now()
    return contents.map((content, i) => ({
      content, tags: [], mentions: [], reblog: null, language: null,
      in_reply_to_id: null, in_reply_to_account_id: null,
      created_at: new Date(now - i * 60_000).toISOString(),
    }))
  }

  function runDup(posts: ReturnType<typeof makeContentPosts>) {
    return scoreAccountSignals({
      account: makeAccount('Tester'),
      posts,
      instanceLanguage: null,
      timezone: null,
      opts: {},
      accountSignalConfig: allOffAccount,
      activitySignalConfig: allOffActivity,
      postSignalConfig: { ...allOffPost, duplicatePosts: { enabled: true, score: DUP_SCORE } },
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it('fires on 2 identical posts out of 3 total (small sample repeat)', () => {
    const posts = makeContentPosts(['spam text here', 'spam text here', 'different text'])
    const { score, reasons } = runDup(posts)
    expect(score).toBe(DUP_SCORE)
    expect(reasons.some(r => r.includes('duplicate posts'))).toBe(true)
  })

  it('does not fire when all posts in a small sample are unique', () => {
    const posts = makeContentPosts(['one', 'two', 'three'])
    expect(runDup(posts).score).toBe(0)
  })

  it('still requires a majority duplicate once the sample exceeds 5', () => {
    const posts = makeContentPosts(['dup', 'dup', 'a', 'b', 'c', 'd'])
    expect(runDup(posts).score).toBe(0)
  })
})

describe('scoreAccountSignals — strangerReplies', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS

  const STRANGER_SCORE = 20

  function makeAccountWithFollowing(following: number): AdminAccount {
    const a = makeAccount('Tester')
    a.account.following_count = following
    return a
  }

  // Each entry is the account ID a post replies to, or null for a non-reply.
  function makeReplyPosts(targets: (string | null)[]) {
    const now = Date.now()
    return targets.map((acctId, i) => ({
      content: 'hi', tags: [], mentions: [], reblog: null, language: null,
      in_reply_to_id: acctId ? `status-${i}` : null,
      in_reply_to_account_id: acctId,
      created_at: new Date(now - i * 60_000).toISOString(),
    }))
  }

  function run(following: number, targets: (string | null)[]) {
    return scoreAccountSignals({
      account: makeAccountWithFollowing(following),
      posts: makeReplyPosts(targets),
      instanceLanguage: null,
      timezone: null,
      opts: {},
      accountSignalConfig: allOffAccount,
      activitySignalConfig: allOffActivity,
      postSignalConfig: { ...allOffPost, strangerReplies: { enabled: true, score: STRANGER_SCORE } },
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it('awards full score when following zero and all sampled posts reply to 3+ distinct accounts', () => {
    const { score, reasons } = run(0, ['acct-a', 'acct-b', 'acct-c'])
    expect(score).toBe(STRANGER_SCORE)
    expect(reasons.some(r => r.includes('following zero accounts'))).toBe(true)
    expect(reasons.some(r => r.includes('3 different accounts'))).toBe(true)
  })

  it('awards half score when a majority (not all) posts are replies, spread across 3+ accounts', () => {
    const { score } = run(0, ['acct-a', 'acct-b', 'acct-c', null])
    expect(score).toBe(Math.round(STRANGER_SCORE * 0.5))
  })

  it('awards nothing when fewer than half of sampled posts are replies', () => {
    expect(run(0, ['acct-a', 'acct-b', 'acct-c', null, null, null, null]).score).toBe(0)
  })

  it('does not fire when replies target fewer than 3 distinct accounts', () => {
    expect(run(0, ['acct-a', 'acct-a', 'acct-b']).score).toBe(0)
  })

  it('does not fire when the account follows at least one person', () => {
    expect(run(1, ['acct-a', 'acct-b', 'acct-c']).score).toBe(0)
  })

  it('does not fire when there are no replies at all', () => {
    expect(run(0, [null, null, null]).score).toBe(0)
  })
})

describe('scoreAccountSignals — appNamedAfterUsername', () => {
  const allOff = <T,>(defaults: T) =>
    Object.fromEntries(Object.keys(defaults as object).map((k) => [k, { enabled: false, score: 0 }])) as unknown as T
  const APP_SCORE = 35

  function run(username: string, appNames: (string | null | undefined)[], enabled = true) {
    const account = makeAccount('Tester')
    account.username = username
    const posts = appNames.map((name, i) => ({
      content: `post ${i}`, tags: [], mentions: [], reblog: null, language: null,
      in_reply_to_id: null, in_reply_to_account_id: null,
      created_at: new Date(Date.now() - i * 60_000).toISOString(),
      ...(name === undefined ? {} : { application: name === null ? null : { name } }),
    }))
    return scoreAccountSignals({
      account, posts, instanceLanguage: null, timezone: null, opts: {},
      accountSignalConfig: allOff(DEFAULT_ACCOUNT_SIGNALS as AccountSignalsConfig),
      activitySignalConfig: allOff(DEFAULT_ACTIVITY_SIGNALS),
      postSignalConfig: { ...allOff(DEFAULT_POST_SIGNALS), appNamedAfterUsername: { enabled, score: APP_SCORE } },
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it('fires when a post comes from an app named exactly after the username', () => {
    const { score, reasons, signals } = run('firawkoxol', ['Web', 'firawkoxol'])
    expect(score).toBe(APP_SCORE)
    expect(reasons.some((r) => r.includes('"firawkoxol"'))).toBe(true)
    expect(signals).toEqual([{ key: 'appNamedAfterUsername', score: APP_SCORE, detail: 'firawkoxol' }])
  })

  it('ignores case and _ . - and space separators', () => {
    expect(run('americo_koch', ['Americo Koch']).score).toBe(APP_SCORE)
    expect(run('americo.koch', ['AMERICO-KOCH']).score).toBe(APP_SCORE)
  })

  it('scores once however many posts match', () => {
    expect(run('firawkoxol', ['firawkoxol', 'firawkoxol', 'firawkoxol']).score).toBe(APP_SCORE)
  })

  it('does not fire for ordinary clients or partial matches', () => {
    expect(run('alice', ['Web', 'Ivory for iOS', 'Phanpy']).score).toBe(0)
    expect(run('alice', ['alice app', 'Alice\'s bot']).score).toBe(0)
  })

  it('does not fire for a user named after a real client', () => {
    expect(run('web', ['Web']).score).toBe(0)
    expect(run('ice_cubes', ['Ice Cubes']).score).toBe(0)
  })

  it('does not fire when the app is hidden or missing', () => {
    expect(run('alice', [null, undefined]).score).toBe(0)
  })

  it('does not fire when turned off', () => {
    expect(run('firawkoxol', ['firawkoxol'], false).score).toBe(0)
  })
})

describe('scoreAccountSignals — invite request signals', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as ActivitySignalsConfig
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS

  function makeInviteAccount(invite: string | null, createdAt = THIRTY_MIN_AGO): AdminAccount {
    const a = makeAccount('Tester')
    a.invite_request = invite
    a.created_at = createdAt
    a.account.created_at = createdAt
    return a
  }

  function run(account: AdminAccount, enable: Partial<ActivitySignalsConfig>, batchAccounts: AdminAccount[] = [account], registrationMode: RegistrationMode = 'unknown') {
    return scoreAccountSignals({
      // Default commercial keyword lists now scan the reason too; disable them here
      // so these tests isolate the invite-request activity signals.
      account, posts: [], instanceLanguage: null, timezone: null, opts: { commercialKeywordLists: [] },
      accountSignalConfig: allOffAccount,
      activitySignalConfig: { ...allOffActivity, ...enable },
      postSignalConfig: allOffPost,
      firstFollowing: null,
      seenDisplayNames: new Map(),
      inviteBatch: buildInviteRequestBatch(batchAccounts, registrationMode),
    })
  }

  describe('inviteRequestEmpty', () => {
    const enable = { inviteRequestEmpty: { enabled: true, score: 30 } }

    it('fires when the reason is empty and approval is required', () => {
      const { score, reasons } = run(makeInviteAccount(null), enable, [makeInviteAccount(null)], 'approval')
      expect(score).toBe(30)
      expect(reasons[0]).toMatch(/approval-required/)
    })

    it('treats whitespace-only as empty', () => {
      expect(run(makeInviteAccount('   '), enable, [makeInviteAccount('   ')], 'approval').score).toBe(30)
    })

    it.each(['open', 'closed', 'unknown'] as const)('does NOT fire when registration mode is %s', (mode) => {
      expect(run(makeInviteAccount(null), enable, [makeInviteAccount(null)], mode).score).toBe(0)
    })

    it('does not fire when a reason is present', () => {
      expect(run(makeInviteAccount('a genuine reason to join'), enable, undefined, 'approval').score).toBe(0)
    })
  })

  describe('inviteRequestNoField', () => {
    const enable = { inviteRequestNoField: { enabled: true, score: 30 } }
    const reason = 'I would really love to be part of this community'

    it.each(['open', 'closed'] as const)('fires when a reason was given on a %s-registration instance', (mode) => {
      const { score, reasons, signals } = run(makeInviteAccount(reason), enable, undefined, mode)
      expect(score).toBe(30)
      expect(reasons[0]).toBe(`Reason given on a signup with no reason field (registrations: ${mode}) (+30)`)
      expect(signals.map((s) => s.key)).toContain('inviteRequestNoField')
    })

    it('skips pending accounts (signed up before a switch away from approval)', () => {
      const pending = makeInviteAccount(reason)
      pending.approved = false
      expect(run(pending, enable, undefined, 'open').score).toBe(0)
    })

    it('replaces the low-effort checks instead of stacking with them', () => {
      const lowEffort = {
        ...enable,
        inviteRequestShort: { enabled: true, score: 10 },
        inviteRequestRepeats: { enabled: true, score: 10 },
        inviteRequestEqualsUsername: { enabled: true, score: 20 },
      }
      const bot = makeInviteAccount('alice')
      expect(run(bot, lowEffort, undefined, 'open').score).toBe(30)
      expect(run(makeInviteAccount('hiiii'), lowEffort, undefined, 'open').score).toBe(30)
      // Without the signal firing, the low-effort checks still score.
      expect(run(bot, lowEffort, undefined, 'approval').score).toBe(30) // short 10 + equals-username 20
    })

    it('still stacks with promo keywords', () => {
      const withPromo = { ...enable, inviteRequestPromoKeywords: { enabled: true, score: 25 } }
      expect(run(makeInviteAccount('join me at https://spam.example now please'), withPromo, undefined, 'open').score).toBe(55)
    })

    it.each(['approval', 'unknown'] as const)('does NOT fire when registration mode is %s', (mode) => {
      expect(run(makeInviteAccount(reason), enable, undefined, mode).score).toBe(0)
    })

    it('does not fire for an empty or whitespace-only reason', () => {
      expect(run(makeInviteAccount(null), enable, undefined, 'open').score).toBe(0)
      expect(run(makeInviteAccount('   '), enable, undefined, 'closed').score).toBe(0)
    })

    it('is off by default', () => {
      expect(DEFAULT_ACTIVITY_SIGNALS.inviteRequestNoField.enabled).toBe(false)
    })
  })

  describe('inviteRequestTooShort', () => {
    const enable = {
      inviteRequestShort: { enabled: true, score: 10 },
      inviteRequestTooShort: { enabled: true, score: 25 },
    }

    it('fires for a 10–24 char reason and not the <10 tier', () => {
      const { score, reasons } = run(makeInviteAccount('i want to join'), enable) // 14 chars
      expect(score).toBe(25)
      expect(reasons[0]).toMatch(/low-effort/)
    })

    it('yields to the <10 char "very short" tier', () => {
      const { score, reasons } = run(makeInviteAccount('hi'), enable)
      expect(score).toBe(10)
      expect(reasons[0]).toMatch(/Very short/)
    })

    it('does not fire for a full-length reason', () => {
      expect(run(makeInviteAccount('I would really love to be part of this community'), enable).score).toBe(0)
    })
  })

  describe('inviteRequestPromoKeywords', () => {
    const enable = { inviteRequestPromoKeywords: { enabled: true, score: 25 } }

    it('fires on a promotional keyword', () => {
      const { score, reasons } = run(makeInviteAccount('join me for the best casino bonuses around'), enable)
      expect(score).toBe(25)
      expect(reasons[0]).toMatch(/casino/)
    })

    it('fires on a link', () => {
      const { score, reasons } = run(makeInviteAccount('please visit my site at https://spam.example for more'), enable)
      expect(score).toBe(25)
      expect(reasons[0]).toMatch(/link/)
    })

    it('does not fire on a clean reason', () => {
      expect(run(makeInviteAccount('I am a photographer who loves this server'), enable).score).toBe(0)
    })
  })

  describe('inviteRequestDuplicate', () => {
    const enable = { inviteRequestDuplicate: { enabled: true, score: 50 } }
    const REASON = 'I would love to join this wonderful community of yours'

    it('scores ×0.5 when shared with one other account', () => {
      const batch = [makeInviteAccount(REASON), makeInviteAccount(REASON)]
      const { score, reasons } = run(batch[0], enable, batch)
      expect(score).toBe(25)
      expect(reasons[0]).toMatch(/shared with another account/)
    })

    it('scores full when reused by 3+ accounts', () => {
      const batch = [makeInviteAccount(REASON), makeInviteAccount(REASON), makeInviteAccount(REASON)]
      const { score, reasons } = run(batch[0], enable, batch)
      expect(score).toBe(50)
      expect(reasons[0]).toMatch(/reused by 3 accounts/)
    })

    it('does not fire for a unique reason', () => {
      expect(run(makeInviteAccount(REASON), enable).score).toBe(0)
    })

    it('scores by match tiers, counting the other accounts', () => {
      const tiered = { inviteRequestDuplicate: { enabled: true, score: 60, matchTiers: [{ count: 2, score: 60 }] } }
      const two = [makeInviteAccount(REASON), makeInviteAccount(REASON)]
      const three = [...two, makeInviteAccount(REASON)]
      expect(run(two[0], tiered, two).score).toBe(0)
      expect(run(three[0], tiered, three).score).toBe(60)
    })

    it('does not fire for a short generic phrase shared by several accounts', () => {
      // "I want to join" is 4 tokens but under the 25-char substance bar, so
      // genuine users who type the same common phrase are not flagged.
      const batch = [makeInviteAccount('I want to join'), makeInviteAccount('I want to join'), makeInviteAccount('I want to join')]
      expect(run(batch[0], enable, batch).score).toBe(0)
    })
  })

  describe('inviteRequestNearDuplicate', () => {
    const enable = { inviteRequestNearDuplicate: { enabled: true, score: 30 } }

    it('fires on number variants of one substantial template', () => {
      const batch = [
        makeInviteAccount('I would really like to join this great community 111'),
        makeInviteAccount('I would really like to join this great community 222'),
        makeInviteAccount('I would really like to join this great community 333'),
      ]
      const { score, reasons } = run(batch[0], enable, batch)
      expect(score).toBe(30)
      expect(reasons[0]).toMatch(/Near-identical/)
    })

    it('fires on non-Latin (Cyrillic) reasons sharing a skeleton', () => {
      const batch = [
        makeInviteAccount('привет я очень хочу присоединиться к вашему сообществу 111'),
        makeInviteAccount('привет я очень хочу присоединиться к вашему сообществу 222'),
        makeInviteAccount('привет я очень хочу присоединиться к вашему сообществу 333'),
      ]
      expect(run(batch[0], enable, batch).score).toBe(30)
    })

    it('is suppressed when the exact-duplicate signal already fired', () => {
      const REASON = 'the exact same reason text here'
      const batch = [makeInviteAccount(REASON), makeInviteAccount(REASON), makeInviteAccount(REASON)]
      const { reasons } = run(batch[0], {
        inviteRequestDuplicate: { enabled: true, score: 50 },
        inviteRequestNearDuplicate: { enabled: true, score: 30 },
      }, batch)
      expect(reasons.some((r) => /Near-identical/.test(r))).toBe(false)
      expect(reasons.some((r) => /Identical/.test(r))).toBe(true)
    })

    it('scores identical text as near-duplicate when the exact tiers give less', () => {
      const REASON = 'the exact same reason text here'
      const batch = [makeInviteAccount(REASON), makeInviteAccount(REASON)]
      const { score, reasons } = run(batch[0], {
        inviteRequestDuplicate: { enabled: true, score: 50, matchTiers: [{ count: 5, score: 50 }] },
        inviteRequestNearDuplicate: { enabled: true, score: 30 },
      }, batch)
      expect(score).toBe(15)
      expect(reasons).toEqual(['Near-identical invite request to another account in this scan batch (identical) (+15)'])
    })

    it('says how many near-duplicate matches are identical', () => {
      const REASON = 'I would really like to join this great community 111'
      const batch = [
        makeInviteAccount(REASON), makeInviteAccount(REASON),
        makeInviteAccount('I would really like to join this great community 222'),
      ]
      const { reasons } = run(batch[0], { inviteRequestNearDuplicate: { enabled: true, score: 30 } }, batch)
      expect(reasons).toEqual(['Near-identical invite request to 2 other accounts in this scan batch, 1 of them identical (+30)'])
    })

    it('counts only the exact signal when it scores at least as much', () => {
      const REASON = 'the exact same reason text here'
      const batch = [makeInviteAccount(REASON), makeInviteAccount(REASON)]
      expect(run(batch[0], {
        inviteRequestDuplicate: { enabled: true, score: 50 },
        inviteRequestNearDuplicate: { enabled: true, score: 30 },
      }, batch).score).toBe(25)
    })

    it('scores by match tiers', () => {
      const batch = [
        makeInviteAccount('I would really like to join this great community 111'),
        makeInviteAccount('I would really like to join this great community 222'),
      ]
      expect(run(batch[0], { inviteRequestNearDuplicate: { enabled: true, score: 30, matchTiers: [{ count: 1, score: 30 }] } }, batch).score).toBe(30)
    })
  })

  describe('inviteRequestBurst', () => {
    const enable = { inviteRequestBurst: { enabled: true, score: 15 } }
    const REASON = 'let me in please i am a real person'
    const now = Date.now()
    const at = (msAgo: number) => new Date(now - msAgo).toISOString()

    it('fires for 3+ identical reasons created within 30 minutes', () => {
      const batch = [
        makeInviteAccount(REASON, at(0)),
        makeInviteAccount(REASON, at(5 * 60_000)),
        makeInviteAccount(REASON, at(10 * 60_000)),
      ]
      const { score, reasons } = run(batch[0], enable, batch)
      expect(score).toBe(15)
      expect(reasons[0]).toMatch(/signup burst/)
    })

    it('does not fire when the cluster spans more than 30 minutes', () => {
      const batch = [
        makeInviteAccount(REASON, at(0)),
        makeInviteAccount(REASON, at(20 * 60_000)),
        makeInviteAccount(REASON, at(45 * 60_000)),
      ]
      expect(run(batch[0], enable, batch).score).toBe(0)
    })
  })
})

// ── Business-entity suffix signals ───────────────────────────────────────────

describe('scoreAccountSignals — displayNameBusiness', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig

  const BUSINESS_SCORE = 15

  function run(displayName: string) {
    return scoreAccountSignals({
      account: makeAccount(displayName),
      posts: [],
      instanceLanguage: null,
      timezone: null,
      opts: { homoglyphMatching: { enabled: false } },
      accountSignalConfig: { ...allOffAccount, displayNameBusiness: { enabled: true, score: BUSINESS_SCORE } },
      activitySignalConfig: allOffActivity,
      postSignalConfig: allOffPost,
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it.each(['Ltd', 'LLC', 'Inc', 'Corp', 'GmbH', 'Pty', 'AG', 'PLC'])(
    'fires on BUSINESS_PLAIN suffix "%s"',
    (suffix) => {
      const { score, reasons } = run(`Acme ${suffix}`)
      expect(score).toBe(BUSINESS_SCORE)
      expect(reasons.some(r => r.includes('business entity suffix'))).toBe(true)
    }
  )

  it.each(['Co.', 'S.A.', 'B.V.', 'S.R.L.'])(
    'fires on BUSINESS_DOTTED suffix "%s"',
    (suffix) => {
      const { score } = run(`Acme ${suffix}`)
      expect(score).toBe(BUSINESS_SCORE)
    }
  )

  it('does not fire on a plain personal display name', () => {
    expect(run('Alice Smith').score).toBe(0)
  })

  it('does not fire when the signal is disabled', () => {
    const result = scoreAccountSignals({
      account: makeAccount('Acme LLC'),
      posts: [],
      instanceLanguage: null,
      timezone: null,
      opts: {},
      accountSignalConfig: { ...allOffAccount, displayNameBusiness: { enabled: false, score: BUSINESS_SCORE } },
      activitySignalConfig: allOffActivity,
      postSignalConfig: allOffPost,
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
    expect(result.score).toBe(0)
  })
})

// ── noDisplayName ─────────────────────────────────────────────────────────

describe('scoreAccountSignals — noDisplayName', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig

  const NO_DN_SCORE = 5

  function run(displayName: string, approved: boolean) {
    const account = makeAccount(displayName)
    account.approved = approved
    return scoreAccountSignals({
      account,
      posts: [],
      instanceLanguage: null,
      timezone: null,
      opts: {},
      accountSignalConfig: { ...allOffAccount, noDisplayName: { enabled: true, score: NO_DN_SCORE } },
      activitySignalConfig: allOffActivity,
      postSignalConfig: allOffPost,
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it('fires for an approved account with no display name', () => {
    const { score, reasons } = run('', true)
    expect(score).toBe(NO_DN_SCORE)
    expect(reasons.some(r => r.includes('No display name set'))).toBe(true)
  })

  it('does not fire for a pending (not yet approved) account, which cannot set one', () => {
    const { score, reasons } = run('', false)
    expect(score).toBe(0)
    expect(reasons).toEqual([])
  })

  it('does not fire once approved even if display name is still unset', () => {
    expect(run('Alice', true).score).toBe(0)
  })
})

// ── noAvatar ──────────────────────────────────────────────────────────────

describe('scoreAccountSignals — noAvatar', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig

  function run(approved: boolean) {
    const account = makeAccount('Alice')
    account.approved = approved
    account.account.avatar = ''
    return scoreAccountSignals({
      account,
      posts: [],
      instanceLanguage: null,
      timezone: null,
      opts: { noAvatar: { enabled: true, score: 10 } },
      accountSignalConfig: allOffAccount,
      activitySignalConfig: allOffActivity,
      postSignalConfig: allOffPost,
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it('fires for an approved account with no avatar', () => {
    const { score, reasons } = run(true)
    expect(score).toBe(5) // 30 min old: half of the 24h-rate score
    expect(reasons.some(r => r.includes('No profile picture'))).toBe(true)
  })

  it('does not fire for a pending (not yet approved) account, which cannot set one', () => {
    const { score, reasons } = run(false)
    expect(score).toBe(0)
    expect(reasons).toEqual([])
  })
})

// ── emptyBio ──────────────────────────────────────────────────────────────

describe('scoreAccountSignals — emptyBio', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig

  function run(approved: boolean) {
    const account = makeAccount('Alice')
    account.approved = approved
    account.account.note = ''
    return scoreAccountSignals({
      account,
      posts: [],
      instanceLanguage: null,
      timezone: null,
      opts: { emptyBio: { enabled: true, score: 8 } },
      accountSignalConfig: allOffAccount,
      activitySignalConfig: allOffActivity,
      postSignalConfig: allOffPost,
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it('fires for an approved account with no bio', () => {
    const { score, reasons } = run(true)
    expect(score).toBe(8)
    expect(reasons.some(r => r.includes('Empty bio'))).toBe(true)
  })

  it('does not fire for a pending (not yet approved) account, which cannot set one', () => {
    const { score, reasons } = run(false)
    expect(score).toBe(0)
    expect(reasons).toEqual([])
  })
})

// ── noHeader ──────────────────────────────────────────────────────────────

describe('scoreAccountSignals — noHeader', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig

  function run(approved: boolean) {
    const account = makeAccount('Alice')
    account.approved = approved
    account.account.header = ''
    // noHeader only fires past 24h old; the shared THIRTY_MIN_AGO fixture is too fresh.
    account.created_at = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
    return scoreAccountSignals({
      account,
      posts: [],
      instanceLanguage: null,
      timezone: null,
      opts: { noHeader: { enabled: true, score: 5 } },
      accountSignalConfig: allOffAccount,
      activitySignalConfig: allOffActivity,
      postSignalConfig: allOffPost,
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it('fires for an approved account with no header past 24h', () => {
    const { score, reasons } = run(true)
    expect(score).toBe(5)
    expect(reasons.some(r => r.includes('No header/banner image'))).toBe(true)
  })

  it('does not fire for a pending (not yet approved) account, which cannot set one', () => {
    const { score, reasons } = run(false)
    expect(score).toBe(0)
    expect(reasons).toEqual([])
  })
})

// ── unconfirmedEmail ──────────────────────────────────────────────────────────

describe('scoreAccountSignals — unconfirmedEmail', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig

  const ONE_HOUR_MS = 60 * 60 * 1000
  const ONE_DAY_MS = 24 * ONE_HOUR_MS

  // Bands are passed pre-sorted descending by hours, matching what
  // buildScoringOptions does in production before calling the scorer.
  function run(confirmed: boolean, ageMs: number, opts: { enabled?: boolean; bands?: { hours: number; score: number }[] } = {}) {
    const { enabled = true, bands = [{ hours: 72, score: 15 }] } = opts
    const account = makeAccount('Alice')
    account.confirmed = confirmed
    account.created_at = new Date(Date.now() - ageMs).toISOString()
    return scoreAccountSignals({
      account,
      posts: [],
      instanceLanguage: null,
      timezone: null,
      opts: { unconfirmedEmail: { enabled, bands } },
      accountSignalConfig: allOffAccount,
      activitySignalConfig: allOffActivity,
      postSignalConfig: allOffPost,
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
  }

  it('fires for an unconfirmed account older than the period', () => {
    const { score, reasons } = run(false, 4 * ONE_DAY_MS)
    expect(score).toBe(15)
    expect(reasons.some(r => r.includes('still unconfirmed after 3 days'))).toBe(true)
  })

  it('does not fire for a confirmed account', () => {
    expect(run(true, 4 * ONE_DAY_MS).score).toBe(0)
  })

  it('does not fire when younger than the period', () => {
    expect(run(false, ONE_DAY_MS).score).toBe(0)
  })

  it('supports sub-day periods in hours', () => {
    const { score, reasons } = run(false, 8 * ONE_HOUR_MS, { bands: [{ hours: 6, score: 15 }] })
    expect(score).toBe(15)
    expect(reasons.some(r => r.includes('still unconfirmed after 6 hours'))).toBe(true)
  })

  it('does not fire when younger than an hours-based period', () => {
    expect(run(false, 4 * ONE_HOUR_MS, { bands: [{ hours: 6, score: 15 }] }).score).toBe(0)
  })

  it('does not fire when disabled', () => {
    expect(run(false, 4 * ONE_DAY_MS, { enabled: false }).score).toBe(0)
  })

  it('awards the highest tier the account age has crossed, not every tier it passed', () => {
    const bands = [{ hours: 168, score: 30 }, { hours: 72, score: 15 }, { hours: 6, score: 5 }]
    const { score, reasons } = run(false, 4 * ONE_DAY_MS, { bands })
    expect(score).toBe(15)
    expect(reasons.some(r => r.includes('still unconfirmed after 3 days'))).toBe(true)
  })

  it('awards the top tier once the account crosses it too', () => {
    const bands = [{ hours: 168, score: 30 }, { hours: 72, score: 15 }, { hours: 6, score: 5 }]
    const { score, reasons } = run(false, 8 * ONE_DAY_MS, { bands })
    expect(score).toBe(30)
    expect(reasons.some(r => r.includes('still unconfirmed after 7 days'))).toBe(true)
  })
})

// ── firstFollowBskyBridgy ─────────────────────────────────────────────────────

describe('scoreAccountSignals — firstFollowBskyBridgy', () => {
  const allOffActivity = Object.fromEntries(
    Object.keys(DEFAULT_ACTIVITY_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_ACTIVITY_SIGNALS
  const allOffPost = Object.fromEntries(
    Object.keys(DEFAULT_POST_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as typeof DEFAULT_POST_SIGNALS
  const allOffAccount = Object.fromEntries(
    Object.keys(DEFAULT_ACCOUNT_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
  ) as unknown as AccountSignalsConfig

  const BRIDGY_SCORE = 40

  function run(firstFollowing: { acct: string } | null) {
    return scoreAccountSignals({
      account: makeAccount('Alice'),
      posts: [],
      instanceLanguage: null,
      timezone: null,
      opts: {},
      accountSignalConfig: allOffAccount,
      activitySignalConfig: {
        ...allOffActivity,
        firstFollowBskyBridgy: { enabled: true, score: BRIDGY_SCORE },
      },
      postSignalConfig: allOffPost,
      firstFollowing,
      seenDisplayNames: new Map(),
    })
  }

  it('fires when the first followed account is the Bluesky bridge bot', () => {
    const { score, reasons } = run({ acct: 'bsky.brid.gy@bsky.brid.gy' })
    expect(score).toBe(BRIDGY_SCORE)
    expect(reasons.some(r => r.includes('Bluesky bridge bot'))).toBe(true)
  })

  it('does not fire when the first followed account is someone else', () => {
    expect(run({ acct: 'alice@mastodon.social' }).score).toBe(0)
  })

  it('does not fire when firstFollowing is null', () => {
    expect(run(null).score).toBe(0)
  })
})

// Modeled on a real spam account: brand-new, no avatar/bio, follows
// nobody, reply-spams a mass-mention lure into unrelated threads. Before
// the duplicatePosts small-sample fix and strangerReplies, this scored
// well under the default silence threshold (70).
describe('scoreAccountSignals — real-world case: mass-mention reply-spam bot', () => {
  it('scores well past the default silence threshold under default signal configs', () => {
    const account: AdminAccount = {
      id: '1', username: 'RandoBot482', domain: null, email: 'nobody@example.com',
      created_at: THIRTY_MIN_AGO, ip: '1.2.3.4', ips: [],
      confirmed: true, suspended: false, silenced: false, disabled: false,
      approved: true, invite_request: null, invited_by_account: null,
      account: {
        display_name: 'RandoBot482', note: '',
        avatar: 'https://example.social/avatars/original/missing.png',
        header: 'https://example.social/headers/original/missing.png',
        bot: false, fields: [],
        followers_count: 1, following_count: 0, statuses_count: 3,
        created_at: THIRTY_MIN_AGO, last_status_at: null,
      },
    }
    const lureText = Array.from({ length: 25 }, (_, i) => `@stranger${i}`).join(' ') +
      ' Please contact this person as soon as possible, it is a very important matter.'
    const posts = [
      {
        content: lureText, tags: [], mentions: Array.from({ length: 25 }, (_, i) => ({ id: String(i) })),
        reblog: null, language: 'en', in_reply_to_id: 'thread-1', in_reply_to_account_id: 'account-1',
        created_at: THIRTY_MIN_AGO,
      },
      {
        content: 'Hi, I found your profile and wanted to say hello', tags: [], mentions: [{ id: '99' }],
        reblog: null, language: 'en', in_reply_to_id: 'thread-2', in_reply_to_account_id: 'account-2',
        created_at: THIRTY_MIN_AGO,
      },
      {
        content: lureText, tags: [], mentions: Array.from({ length: 25 }, (_, i) => ({ id: String(i) })),
        reblog: null, language: 'en', in_reply_to_id: 'thread-3', in_reply_to_account_id: 'account-3',
        created_at: THIRTY_MIN_AGO,
      },
    ]
    const { score, reasons } = scoreAccountSignals({
      account,
      posts,
      instanceLanguage: null,
      timezone: null,
      opts: {},
      accountSignalConfig: DEFAULT_ACCOUNT_SIGNALS,
      activitySignalConfig: DEFAULT_ACTIVITY_SIGNALS,
      postSignalConfig: DEFAULT_POST_SIGNALS,
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
    expect(reasons.some(r => r.includes('mention'))).toBe(true)
    expect(reasons.some(r => r.includes('duplicate posts'))).toBe(true)
    expect(reasons.some(r => r.includes('following zero accounts'))).toBe(true)
    expect(score).toBeGreaterThanOrEqual(70)
  })
})
