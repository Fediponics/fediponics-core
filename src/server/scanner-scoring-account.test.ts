import { describe, it, expect } from 'vitest'
import { scoreAccountSignals, cleanHtml } from './scanner-scoring-account.js'
import { DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS } from '../shared/scanner-signal-configs.js'
import type { AccountSignalsConfig } from '../shared/scanner-signal-configs.js'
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

function run(displayName: string, seenDisplayNames: Map<string, number>) {
  return scoreAccountSignals({
    account: makeAccount(displayName),
    posts: [], instanceLanguage: null, timezone: null, opts: {},
    accountSignalConfig: onlySharedDn,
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
