import { describe, it, expect } from 'vitest'
import {
  canonicalGroups, conditionsKey, defaultCondition, evaluateCondition, highlightRanges, highlightTerms,
  isValidCondition, normalizeConditionValue, regexProblem, resolveRuleMode,
  type PostFacts, type RuleCondition,
} from './timeline-scan-rules.ts'

const marked = (text: string, terms: string[]) => highlightRanges(text, terms).map(([s, e]) => text.slice(s, e))

describe('highlightRanges', () => {
  it('finds every occurrence, ignoring case', () => {
    expect(marked('Mastodon account restricted. Your MASTODON account', ['mastodon'])).toEqual(['Mastodon', 'MASTODON'])
  })

  it('maps lookalike letters, accents and spacing back to the original text', () => {
    expect(marked('Ihr Kоnto   wurde gesperrt', ['konto wurde'])).toEqual(['Kоnto   wurde'])
    expect(marked('vorübergehend eingeschränkt', ['vorubergehend'])).toEqual(['vorübergehend'])
    expect(marked('café au lait', ['cafe'])).toEqual(['café'])
    expect(marked('🚨 alert 🚨 alert', ['alert'])).toEqual(['alert', 'alert'])
  })

  it('merges overlapping terms and skips empty ones', () => {
    expect(marked('share.google/abc', ['share.google', 'google/abc', ' '])).toEqual(['share.google/abc'])
    expect(highlightRanges('nothing here', ['spam'])).toEqual([])
  })
})

describe('highlightTerms', () => {
  it('takes text and domain "contains" values, and what a pattern matched', () => {
    expect(highlightTerms([
      { field: 'text', operator: 'contains', value: 'restricted' },
      { field: 'text', operator: 'not_contains', value: 'satire' },
      { field: 'link_domain', operator: 'contains', value: 'share.google' },
      { field: 'text', operator: 'matches', value: 'verif(y|ication)' },
      { field: 'mentions_count', operator: '>', value: 10 },
    ], 'Verify now. Verification needed')).toEqual(['restricted', 'share.google', 'Verify', 'Verification'])
  })
})

const facts = (over: Partial<PostFacts>): PostFacts => ({
  text: '', original_text: '', link_domains: [], language: null, account_domain: null, links_count: 0, mentions_count: 0,
  hashtags_count: 0, media_count: 0, account_age_days: 0, followers_count: 0, following_count: 0, statuses_count: 0,
  mentions_local_account: 0, has_content_warning: 0, has_poll: 0, is_bot: 0, has_avatar: 0, has_bio: 0, ...over,
})

describe('text conditions', () => {
  it('match a phrase typed with extra spaces or a line break', () => {
    const post = facts({ text: 'buy now cheap' })
    expect(evaluateCondition({ field: 'text', operator: 'contains', value: 'buy  now' }, post)).toBe(true)
    expect(evaluateCondition({ field: 'text', operator: 'contains', value: 'now\ncheap' }, post)).toBe(true)
  })
})

describe('pattern conditions', () => {
  const cond = (field: RuleCondition['field'], operator: RuleCondition['operator'], value: string): RuleCondition => ({ field, operator, value })

  it('match the original or the folded text, ignoring case', () => {
    const post = facts({ original_text: 'Ihr Konto wurde vorübergehend GESPERRT', text: 'ihr konto wurde vorubergehend gesperrt' })
    expect(evaluateCondition(cond('text', 'matches', 'vorübergehend\\s+gesperrt'), post)).toBe(true)
    expect(evaluateCondition(cond('text', 'matches', 'vorubergehend gesperrt'), post)).toBe(true)
    expect(evaluateCondition(cond('text', 'not_matches', 'konto.*gesperrt'), post)).toBe(false)
    expect(evaluateCondition(cond('text', 'matches', '^gesperrt'), post)).toBe(false)
  })

  it('match any link domain, and the account domain', () => {
    const post = facts({ link_domains: ['example.org', 'k3j9x8q2wz.xyz'], account_domain: 'mstdn42.example' })
    expect(evaluateCondition(cond('link_domain', 'matches', '^[a-z0-9]{10,}\\.xyz$'), post)).toBe(true)
    expect(evaluateCondition(cond('link_domain', 'not_matches', '\\.top$'), post)).toBe(true)
    expect(evaluateCondition(cond('account_domain', 'matches', '^mstdn\\d+\\.'), post)).toBe(true)
    expect(evaluateCondition(cond('account_domain', 'matches', '^mstdn\\d+\\.'), facts({}))).toBe(false)
  })

  it('are validated with the scanner\'s rules', () => {
    expect(isValidCondition(cond('text', 'matches', 'spam(?=now)'))).toBe(false)
    expect(regexProblem('spam(?=now)')).toMatch(/.+/)
    expect(regexProblem('(unclosed')).toMatch(/.+/)
    expect(regexProblem('x'.repeat(201))).toMatch(/too long/)
    expect(regexProblem('verif(y|ication)')).toBeNull()
    expect(isValidCondition(cond('language', 'matches', 'de'))).toBe(false)
    expect(normalizeConditionValue('link_domain', ' ^Spam\\.(xyz|top)$/x ', 'matches')).toBe('^Spam\\.(xyz|top)$/x')
  })

  it('never match when the pattern doesn\'t compile, either way round', () => {
    expect(evaluateCondition(cond('text', 'matches', '(bad'), facts({ text: '(bad' }))).toBe(false)
    expect(evaluateCondition(cond('text', 'not_matches', '(bad'), facts({ text: 'fine' }))).toBe(false)
  })
})

describe('defaultCondition', () => {
  it('starts numeric fields at their suspicious end', () => {
    expect(defaultCondition('account_age_days')).toEqual({ field: 'account_age_days', operator: '<', value: 7 })
    expect(defaultCondition('followers_count')).toEqual({ field: 'followers_count', operator: '<', value: 5 })
    expect(defaultCondition('statuses_count')).toEqual({ field: 'statuses_count', operator: '<', value: 5 })
    expect(defaultCondition('links_count')).toEqual({ field: 'links_count', operator: '>', value: 0 })
    expect(defaultCondition('following_count')).toEqual({ field: 'following_count', operator: '>', value: 0 })
  })
})

describe('resolveRuleMode', () => {
  const groups: RuleCondition[][] = [[{ field: 'link_domain', operator: 'contains', value: 'share.google' }]]
  const zero = { posts_checked: 0, posts_matched: 0 }
  const ready = { posts_checked: 300, posts_matched: 3 }

  it('compares conditions as saved, so spacing, case and key order are no change', () => {
    const retyped = [[{ value: ' Share.Google ', operator: 'contains', field: 'link_domain' }]] as RuleCondition[][]
    expect(canonicalGroups(retyped)).toBe(canonicalGroups(groups))
    expect(resolveRuleMode({ mode: 'report', groups, ...ready }, { mode: 'report', groups: retyped })).toMatchObject({ mode: 'report', conditionsChanged: false })
  })

  it('treats text that matches the same posts as the same, case and spacing included, but not patterns', () => {
    const text = (value: string, operator: RuleCondition['operator'] = 'contains'): RuleCondition[][] => [[{ field: 'text', operator, value }]]
    expect(conditionsKey(text('Temporarily  restricted'))).toBe(conditionsKey(text('temporarily restricted')))
    expect(resolveRuleMode({ mode: 'report', groups: text('temporarily restricted'), ...ready }, { mode: 'report', groups: text('Temporarily restricted') }))
      .toMatchObject({ mode: 'report', conditionsChanged: false })
    expect(conditionsKey(text('Spam', 'matches'))).not.toBe(conditionsKey(text('spam', 'matches')))
  })

  it('blocks reporting without a dry run, or when the dry run is too broad, and allows it otherwise', () => {
    expect(resolveRuleMode(null, { mode: 'report', groups }).blocker).toMatch(/checked 0 of the 200.*both on/)
    expect(resolveRuleMode({ mode: 'review', groups, ...zero }, { mode: 'report', groups }).blocker).toMatch(/checked 0/)
    expect(resolveRuleMode({ mode: 'review', groups, posts_checked: 200, posts_matched: 10 }, { mode: 'report', groups }).blocker).toMatch(/5%/)
    expect(resolveRuleMode({ mode: 'review', groups, ...ready }, { mode: 'report', groups }).blocker).toBeNull()
    const other: RuleCondition[][] = [[{ field: 'has_poll', operator: '=', value: 1 }]]
    expect(resolveRuleMode({ mode: 'review', groups, ...ready }, { mode: 'report', groups: other }).blocker).toMatch(/checked 0/)
  })

  it('keeps a reporting rule reporting unless its conditions change', () => {
    const broad = { posts_checked: 400, posts_matched: 40 }
    expect(resolveRuleMode({ mode: 'report', groups, ...broad }, { mode: 'report', groups }))
      .toEqual({ mode: 'report', blocker: null, heldBack: null, broad: true, conditionsChanged: false, counts: broad })
    const other: RuleCondition[][] = [[{ field: 'has_poll', operator: '=', value: 1 }]]
    expect(resolveRuleMode({ mode: 'report', groups, ...broad }, { mode: 'report', groups: other })).toMatchObject({ mode: 'review', conditionsChanged: true })
  })

  it('takes a dry run on recent posts as the counts of conditions that have none yet', () => {
    const other: RuleCondition[][] = [[{ field: 'has_poll', operator: '=', value: 1 }]]
    const sample = { posts_checked: 200, posts_matched: 2 }
    expect(resolveRuleMode(null, { mode: 'report', groups }, sample))
      .toEqual({ mode: 'report', blocker: null, heldBack: null, broad: false, conditionsChanged: true, counts: sample })
    // A reporting rule's new conditions keep it reporting if their dry run passes, and not if it's broad.
    expect(resolveRuleMode({ mode: 'report', groups, ...ready }, { mode: 'report', groups: other }, sample)).toMatchObject({ mode: 'report', counts: sample })
    // Held back for being broad, which a moderator can accept, so the reason is given.
    expect(resolveRuleMode({ mode: 'report', groups, ...ready }, { mode: 'report', groups: other }, { posts_checked: 200, posts_matched: 9 }))
      .toMatchObject({ mode: 'review', blocker: null, broad: true, heldBack: expect.stringMatching(/4.5%|5%/) })
    expect(resolveRuleMode({ mode: 'report', groups, ...ready }, { mode: 'report', groups: other }, { posts_checked: 200, posts_matched: 9 }, true))
      .toMatchObject({ mode: 'report', heldBack: null })
    // Enough live counts win over a sample; too few give way to one that checked more.
    expect(resolveRuleMode({ mode: 'review', groups, ...ready }, { mode: 'review', groups }, sample).counts).toEqual(ready)
    expect(resolveRuleMode({ mode: 'review', groups, posts_checked: 50, posts_matched: 0 }, { mode: 'report', groups }, sample))
      .toMatchObject({ blocker: null, counts: sample })
    const live = { posts_checked: 190, posts_matched: 1 }
    expect(resolveRuleMode({ mode: 'review', groups, ...live }, { mode: 'review', groups }, { posts_checked: 120, posts_matched: 0 }).counts)
      .toEqual(live)
  })

  it('lets a moderator accept a share over the limit, but never too few posts', () => {
    const wave = { posts_checked: 200, posts_matched: 30 }
    expect(resolveRuleMode(null, { mode: 'report', groups }, wave)).toMatchObject({ broad: true, blocker: expect.stringMatching(/15%/) })
    expect(resolveRuleMode(null, { mode: 'report', groups }, wave, true)).toMatchObject({ mode: 'report', broad: true, blocker: null })
    const few = { posts_checked: 40, posts_matched: 30 }
    expect(resolveRuleMode(null, { mode: 'report', groups }, few, true)).toMatchObject({ broad: false, blocker: expect.stringMatching(/checked 40/) })
  })
})
