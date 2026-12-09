import { describe, expect, it } from 'vitest'
import { extractPostFacts, linkHrefs, type StreamStatus } from './post-facts.js'
import { isValidGroups, matchingGroup, normalizeDomain, type RuleCondition } from '../../shared/timeline-scan-rules.js'

const NOW = Date.parse('2026-11-02T12:00:00Z')

function mention(n: number): string {
  return Array.from({ length: n }, (_, i) =>
    `<span class="h-card"><a href="https://a.example/@u${i}" class="u-url mention">@<span>u${i}</span></a></span>`).join(' ')
}

function status(over: Partial<StreamStatus> = {}): StreamStatus {
  return {
    id: '1',
    content: '<p>hello</p>',
    mentions: [],
    tags: [],
    media_attachments: [],
    account: {
      acct: 'spammer@bad.example',
      created_at: '2026-10-30T00:00:00.000Z',
      followers_count: 0,
      following_count: 3,
      statuses_count: 12,
      bot: false,
      avatar: 'https://bad.example/avatars/original/missing.png',
      note: '',
    },
    ...over,
  }
}

const shareGoogleRule: RuleCondition[][] = [[
  { field: 'link_domain', operator: 'contains', value: 'share.google' },
  { field: 'mentions_count', operator: '>', value: 10 },
]]

const phishingRule: RuleCondition[][] = [
  [
    { field: 'text', operator: 'contains', value: 'Mastodon account' },
    { field: 'text', operator: 'contains', value: 'temporarily restricted' },
    { field: 'mentions_count', operator: '>', value: 10 },
  ],
  [
    { field: 'text', operator: 'contains', value: 'mastodon-konto' },
    { field: 'text', operator: 'contains', value: 'vorübergehend eingeschränkt' },
    { field: 'mentions_count', operator: '>', value: 10 },
  ],
]

describe('linkHrefs', () => {
  it('skips mention and hashtag links', () => {
    const html = `${mention(2)} <a href="https://example.com/tags/x" class="mention hashtag" rel="tag">#x</a> <a href="https://share.google/abc?a=1&amp;b=2" rel="nofollow">share.google/abc</a>`
    expect(linkHrefs(html)).toEqual(['https://share.google/abc?a=1&b=2'])
  })

  it('skips unclassed links to a mentioned account, ignoring host case and fragment', () => {
    const html = '<a href="https://Lemmy.World/u/bob#top">@bob@lemmy.world</a> <a href="https://lemmy.world/u/alice">alice</a>'
    expect(linkHrefs(html, ['https://lemmy.world/u/bob'])).toEqual(['https://lemmy.world/u/alice'])
  })

  it('keeps a link to a mentioned account unless its text reads as a mention', () => {
    const html = '<a href="https://shop.example/buy">buy now</a> <a href="https://shop.example/buy"><span>@</span>buy</a>'
    expect(linkHrefs(html, ['https://shop.example/buy'])).toEqual(['https://shop.example/buy'])
    expect(linkHrefs('<a href="https://shop.example/buy"><span>@</span>buy</a>', ['https://shop.example/buy'])).toEqual([])
  })
})

describe('extractPostFacts', () => {
  it('reads counts, account fields and link domains', () => {
    const facts = extractPostFacts(status({
      content: `<p>${mention(3)} buy now <a href="https://www.shop.example/x">link</a></p>`,
      mentions: [{}, {}, {}],
      card: { url: 'https://cdn.other.example/page' },
      spoiler_text: 'CW',
      language: 'EN',
    }), NOW)
    expect(facts).toMatchObject({
      link_domains: ['www.shop.example', 'cdn.other.example'],
      language: 'en',
      account_domain: 'bad.example',
      links_count: 1,
      mentions_count: 3,
      account_age_days: 3,
      statuses_count: 12,
      has_content_warning: 1,
      has_avatar: 0,
      has_bio: 0,
    })
    // Mentions are stripped from the text rules match against.
    expect(facts.text).toBe('cw buy now link')
  })

  it('flags a mention of an account on the scanned instance', () => {
    const local = (mentions: unknown[]) => extractPostFacts(status({ mentions }), NOW).mentions_local_account
    expect(local([{ acct: 'bob@other.example' }, { acct: 'alice' }])).toBe(1)
    expect(local([{ acct: 'bob@other.example' }])).toBe(0)
    expect(local([{}, { acct: '' }])).toBe(0)
    expect(extractPostFacts(status({}), NOW).mentions_local_account).toBe(0)
  })

  it('leaves Lemmy-style mention links out of link domains and the link count', () => {
    const content = '<p><a href="https://lemmy.world/u/bob">@bob@lemmy.world</a> see <a href="https://shop.example/x">x</a></p>'
    const facts = extractPostFacts(status({ content, mentions: [{ url: 'https://lemmy.world/u/bob' }] }), NOW)
    expect(facts).toMatchObject({ link_domains: ['shop.example'], links_count: 1, mentions_count: 1 })
    // Without a matching mention, a profile link is a real link.
    expect(extractPostFacts(status({ content }), NOW).link_domains).toEqual(['lemmy.world', 'shop.example'])
  })

  it('ignores malformed mentions', () => {
    const content = '<a href="https://lemmy.world/u/bob">bob</a>'
    for (const mentions of [[null, 5, {}, { url: 7 }, { url: 'not a url' }], 'x' as unknown as unknown[]]) {
      expect(extractPostFacts(status({ content, mentions }), NOW).link_domains).toEqual(['lemmy.world'])
    }
  })

  it('treats missing or odd account values as unknown, so no condition on them matches', () => {
    const facts = extractPostFacts({ id: '1', account: { followers_count: -5, created_at: 'not a date' } }, NOW)
    expect(facts).toMatchObject({ followers_count: null, following_count: null, account_age_days: null, account_domain: null, text: '' })
    expect(matchingGroup([[{ field: 'account_age_days', operator: '<', value: 7 }]], facts)).toBe(-1)
    expect(matchingGroup([[{ field: 'followers_count', operator: '>=', value: 0 }]], facts)).toBe(-1)
    expect(matchingGroup([[{ field: 'followers_count', operator: '!=', value: 3 }]], facts)).toBe(-1)
  })
})

describe('rule matching', () => {
  it('matches the share.google rule only with enough mentions', () => {
    const content = `<p>${mention(11)} <a href="https://share.google/x">share.google/x</a></p>`
    expect(matchingGroup(shareGoogleRule, extractPostFacts(status({ content, mentions: Array(11).fill({}) }), NOW))).toBe(0)
    expect(matchingGroup(shareGoogleRule, extractPostFacts(status({ content, mentions: Array(10).fill({}) }), NOW))).toBe(-1)
  })

  it('matches a subdomain but not a lookalike domain', () => {
    const facts = (href: string) => extractPostFacts(status({ content: `<a href="${href}">x</a>`, mentions: Array(11).fill({}) }), NOW)
    expect(matchingGroup(shareGoogleRule, facts('https://eu.share.google/x'))).toBe(0)
    expect(matchingGroup(shareGoogleRule, facts('https://notshare.google/x'))).toBe(-1)
  })

  it('matches either language branch of the phishing rule, ignoring case, accents and lookalike letters', () => {
    const mentions = Array(12).fill({})
    const english = status({ content: '<p>Your MASTODON ACCOUNT has been temporarily restricted</p>', mentions })
    // Cyrillic "а" and "о" in place of Latin letters, and no umlauts.
    const german = status({ content: '<p>Ihr Mаstоdon-Konto wurde vorubergehend eingeschrankt</p>', mentions })
    const half = status({ content: '<p>Mastodon account notice</p>', mentions })
    expect(matchingGroup(phishingRule, extractPostFacts(english, NOW))).toBe(0)
    expect(matchingGroup(phishingRule, extractPostFacts(german, NOW))).toBe(1)
    expect(matchingGroup(phishingRule, extractPostFacts(half, NOW))).toBe(-1)
  })

  it('supports negated and boolean conditions', () => {
    const groups: RuleCondition[][] = [[
      { field: 'text', operator: 'not_contains', value: 'hello' },
      { field: 'has_avatar', operator: '=', value: 0 },
    ]]
    expect(matchingGroup(groups, extractPostFacts(status({ content: '<p>buy</p>' }), NOW))).toBe(0)
    expect(matchingGroup(groups, extractPostFacts(status(), NOW))).toBe(-1)
  })
})

describe('isValidGroups', () => {
  it('accepts the example rules', () => {
    expect(isValidGroups(shareGoogleRule)).toBe(true)
    expect(isValidGroups(phishingRule)).toBe(true)
  })

  it('refuses rules that would match everything or are malformed', () => {
    expect(isValidGroups([])).toBe(false)
    expect(isValidGroups([[]])).toBe(false)
    expect(isValidGroups([[{ field: 'text', operator: 'contains', value: '  ' }]])).toBe(false)
    expect(isValidGroups([[{ field: 'text', operator: '>', value: 'x' }]])).toBe(false)
    expect(isValidGroups([[{ field: 'mentions_count', operator: '>', value: 1.5 }]])).toBe(false)
    expect(isValidGroups([[{ field: 'has_poll', operator: '=', value: 2 }]])).toBe(false)
    expect(isValidGroups([[{ field: 'nope', operator: '=', value: 1 }]])).toBe(false)
  })
})

describe('normalizeDomain', () => {
  it('reduces a URL or dotted value to a hostname', () => {
    expect(normalizeDomain('https://Share.Google/abc')).toBe('share.google')
    expect(normalizeDomain('.share.google.')).toBe('share.google')
    expect(normalizeDomain('share.google/abc')).toBe('share.google')
  })
})
