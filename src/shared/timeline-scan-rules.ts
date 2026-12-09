// Timeline scan rules: a rule matches when ANY of its groups matches, and a
// group matches when ALL of its conditions do. Shared by the rule editor, the
// routes that validate it, and the worker that evaluates it.

import type { RE2JS } from 're2js'
import { normalizeForMatching } from './scanner-text-normalize.js'
import { compileRegexGroup, isValidRegexGroup, matchAllRe2, validateRegexGroup } from './scanner-regex.js'

// Whose public posts are scanned: each is its own Mastodon stream.
export const SCAN_SCOPES = ['remote', 'local', 'all'] as const
export type ScanScope = typeof SCAN_SCOPES[number]
// The scope column's DEFAULT too (028), for instances with no config row yet.
export const DEFAULT_SCAN_SCOPE: ScanScope = 'all'
export const SCAN_SCOPE_LABEL: Record<ScanScope, string> = {
  remote: 'Accounts on other servers',
  local: 'Accounts on this server',
  all: 'Both',
}

export const TEXT_FIELDS = ['text', 'link_domain'] as const
export const STRING_FIELDS = ['language', 'account_domain'] as const
export const NUMERIC_FIELDS = [
  'links_count', 'mentions_count', 'hashtags_count', 'media_count',
  'account_age_days', 'followers_count', 'following_count', 'statuses_count',
] as const
export const BOOLEAN_FIELDS = ['mentions_local_account', 'has_content_warning', 'has_poll', 'is_bot', 'has_avatar', 'has_bio'] as const

export type TextField = typeof TEXT_FIELDS[number]
export type StringField = typeof STRING_FIELDS[number]
export type NumericField = typeof NUMERIC_FIELDS[number]
export type BooleanField = typeof BOOLEAN_FIELDS[number]
export type RuleField = TextField | StringField | NumericField | BooleanField

export const RULE_FIELDS: RuleField[] = [...TEXT_FIELDS, ...STRING_FIELDS, ...NUMERIC_FIELDS, ...BOOLEAN_FIELDS]

// Regex conditions use the bot scanner's RE2 engine and limits (core/shared/scanner-regex.ts).
export const REGEX_OPERATORS = ['matches', 'not_matches'] as const
export const TEXT_OPERATORS = ['contains', 'not_contains', ...REGEX_OPERATORS] as const
export const STRING_OPERATORS = ['=', '!='] as const
export const NUMERIC_OPERATORS = ['>', '<', '>=', '<=', '=', '!='] as const
export type RuleOperator = typeof TEXT_OPERATORS[number] | typeof NUMERIC_OPERATORS[number]

export function isRegexOperator(op: RuleOperator): op is typeof REGEX_OPERATORS[number] {
  return op === 'matches' || op === 'not_matches'
}

// Boolean fields store 1/0 with operator '=', as onboarding conditions do.
export interface RuleCondition {
  field: RuleField
  operator: RuleOperator
  value: string | number
}

// review: matches wait under Review for a moderator. report: they're reported automatically.
export type RuleMode = 'review' | 'report'

export interface TimelineScanRule {
  id: string
  name: string
  enabled: boolean
  mode: RuleMode
  groups: RuleCondition[][]
  report_comment: string
  forward: boolean
}

// Live-stream counts since the rule's conditions last changed.
export interface RuleStats { posts_checked: number; posts_matched: number }

// Reports timeline scan files per instance per hour, whatever the rules say,
// so a bad rule can't flood the moderators. An instance administrator can
// raise it for RAISED_REPORT_LIMIT_HOURS during a spam wave. Mastodon also
// lets one account file at most 400 reports a day.
export const REPORTS_PER_HOUR = 30
export const RAISED_REPORT_LIMITS = [60, 120] as const
export const RAISED_REPORT_LIMIT_HOURS = 24

// A rule matching more than this share of posts, once it has checked enough
// of them, is flagged as too broad.
export const BROAD_RULE_SHARE = 0.02
export const BROAD_RULE_MIN_CHECKED = 200
// How long a dry run on recent posts counts for saving its conditions.
export const DRY_RUN_SAMPLE_MS = 60 * 60_000

export function isBroadRule({ posts_checked, posts_matched }: RuleStats): boolean {
  return posts_checked >= BROAD_RULE_MIN_CHECKED && posts_matched / posts_checked > BROAD_RULE_SHARE
}

export function sharePercent({ posts_checked, posts_matched }: RuleStats): string {
  const pct = (posts_matched / posts_checked) * 100
  return `${pct < 1 && pct > 0 ? pct.toFixed(1) : Math.round(pct)}%`
}

// Why a rule can't be switched to report yet, or null once it has
// checked enough live posts without being broad.
export function reportBlocker(stats: RuleStats): string | null {
  if (stats.posts_checked < BROAD_RULE_MIN_CHECKED) {
    return `It has checked ${stats.posts_checked} of the ${BROAD_RULE_MIN_CHECKED} posts needed since its conditions last changed.`
      + ' Use "Dry run on recent posts" while editing it, or leave it on in review only: live posts are counted while the rule and timeline scan are both on.'
  }
  if (isBroadRule(stats)) {
    return `It matched ${sharePercent(stats)} of the posts it checked. Narrow it to ${BROAD_RULE_SHARE * 100}% or less first.`
  }
  return null
}

export const RULE_LIMITS = {
  name: 100,
  groups: 10,
  conditionsPerGroup: 10,
  textValue: 200,
  // Mastodon's Report::COMMENT_SIZE_LIMIT.
  reportComment: 1000,
} as const

export const RULE_FIELD_LABEL: Record<RuleField, string> = {
  text: 'Post text',
  link_domain: 'Links to domain',
  language: 'Language',
  account_domain: 'Account domain',
  links_count: 'Links',
  mentions_count: 'Mentions',
  hashtags_count: 'Hashtags',
  media_count: 'Media attachments',
  mentions_local_account: 'Mentions an account on this server',
  account_age_days: 'Account age (days)',
  followers_count: 'Followers',
  following_count: 'Following',
  statuses_count: 'Posts',
  has_content_warning: 'Has content warning',
  has_poll: 'Has poll',
  is_bot: 'Marked as bot',
  has_avatar: 'Has avatar',
  has_bio: 'Has bio',
}

export const RULE_OPERATOR_LABEL: Record<RuleOperator, string> = {
  contains: 'contains',
  not_contains: "doesn't contain",
  matches: 'matches pattern',
  not_matches: "doesn't match pattern",
  '>': '>', '<': '<', '>=': '≥', '<=': '≤', '=': '=', '!=': '≠',
}

const has = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v)

export function fieldKind(field: RuleField): 'text' | 'string' | 'numeric' | 'boolean' {
  if (has(TEXT_FIELDS, field)) return 'text'
  if (has(STRING_FIELDS, field)) return 'string'
  if (has(NUMERIC_FIELDS, field)) return 'numeric'
  return 'boolean'
}

export function operatorsFor(field: RuleField): readonly RuleOperator[] {
  switch (fieldKind(field)) {
    case 'text': return TEXT_OPERATORS
    case 'string': return field === 'account_domain' ? [...STRING_OPERATORS, ...REGEX_OPERATORS] : STRING_OPERATORS
    case 'numeric': return NUMERIC_OPERATORS
    case 'boolean': return ['=']
  }
}

// Fields where a low number is the suspicious end, with a starting threshold.
const LOW_IS_SUSPICIOUS: Partial<Record<NumericField, number>> = {
  account_age_days: 7,
  followers_count: 5,
  statuses_count: 5,
}

export function defaultCondition(field: RuleField = 'text'): RuleCondition {
  switch (fieldKind(field)) {
    case 'text': return { field, operator: 'contains', value: '' }
    case 'string': return { field, operator: '=', value: '' }
    case 'numeric': {
      const low = LOW_IS_SUSPICIOUS[field as NumericField]
      return low === undefined ? { field, operator: '>', value: 0 } : { field, operator: '<', value: low }
    }
    case 'boolean': return { field, operator: '=', value: 1 }
  }
}

// "https://Share.Google/x" and ".share.google" both mean share.google.
export function normalizeDomain(value: string): string {
  let v = value.trim().toLowerCase()
  try { if (/^[a-z]+:\/\//.test(v)) v = new URL(v).hostname } catch { /* keep as typed */ }
  return v.split('/')[0].replace(/^\.+|\.+$/g, '')
}

// A condition's value as the evaluator compares it. Applied on save so the
// editor shows what will actually be matched. Patterns are kept as typed.
export function normalizeConditionValue(field: RuleField, value: string, operator?: RuleOperator): string {
  if (operator && isRegexOperator(operator)) return value.trim()
  if (field === 'link_domain' || field === 'account_domain') return normalizeDomain(value)
  if (field === 'language') return value.trim().toLowerCase()
  return value.trim()
}

// Conditions as saved: text and string values normalized, keys in one order.
export function normalizeGroups(groups: RuleCondition[][]): RuleCondition[][] {
  return groups.map((g) => g.map((c) => {
    const kind = fieldKind(c.field)
    return kind === 'text' || kind === 'string'
      ? { field: c.field, operator: c.operator, value: normalizeConditionValue(c.field, String(c.value), c.operator) }
      : { field: c.field, operator: c.operator, value: c.value }
  }))
}

// The stored form of a rule's conditions.
export function canonicalGroups(groups: RuleCondition[][]): string {
  return JSON.stringify(normalizeGroups(groups))
}

// Two sets of conditions with the same key match the same posts: text is
// compared as evaluateCondition reads it, ignoring case and spacing.
export function conditionsKey(groups: RuleCondition[][]): string {
  return JSON.stringify(normalizeGroups(groups).map((g) => g.map((c) => (
    c.field === 'text' && !isRegexOperator(c.operator)
      ? { ...c, value: normalizeForMatching(String(c.value)).replace(/\s+/g, ' ').trim() }
      : c
  ))))
}

export interface ModeDecision {
  // The mode to save: a reporting rule whose new conditions don't pass goes back to review only.
  mode: RuleMode
  // Why the rule can't switch to report, or null.
  blocker: string | null
  // Why a reporting rule's new conditions put it back to review only, or null.
  heldBack: string | null
  // The counts are enough posts, but over the share limit: a moderator can accept that.
  broad: boolean
  conditionsChanged: boolean
  // The counts the rule is judged on, and keeps when saved.
  counts: RuleStats
}

// The one rule for when a rule may report, used by the save routes and the
// editor. `saved` is the stored rule with its counts, or null for a new one.
// `sample` is a dry run of the draft's conditions on recent posts, if any: it
// stands in for live counts the conditions don't have yet. `acceptBroad` is a
// moderator saying they checked the matches and they're spam, as a spam wave
// makes a good rule match a large share: it lifts the share limit, never the
// minimum number of posts.
export function resolveRuleMode(
  saved: (Pick<TimelineScanRule, 'mode' | 'groups'> & RuleStats) | null,
  draft: Pick<TimelineScanRule, 'mode' | 'groups'>,
  sample: RuleStats | null = null,
  acceptBroad = false,
): ModeDecision {
  const conditionsChanged = !saved || conditionsKey(saved.groups) !== conditionsKey(draft.groups)
  const live = saved && !conditionsChanged ? { posts_checked: saved.posts_checked, posts_matched: saved.posts_matched } : null
  // A sample stands in for live counts only while they're short, and only if it checked more posts.
  const useLive = live && (live.posts_checked >= BROAD_RULE_MIN_CHECKED || !sample || sample.posts_checked <= live.posts_checked)
  const counts = useLive ? live : sample ?? { posts_checked: 0, posts_matched: 0 }
  const broad = isBroadRule(counts)
  // A rule already reporting keeps reporting while its conditions stay the same.
  if (saved?.mode === 'report' && !conditionsChanged) return { mode: draft.mode, blocker: null, heldBack: null, broad, conditionsChanged, counts }
  const blocker = broad && acceptBroad ? null : reportBlocker(counts)
  if (saved?.mode === 'report' && draft.mode === 'report' && blocker) {
    return { mode: 'review', blocker: null, heldBack: blocker, broad, conditionsChanged, counts }
  }
  return { mode: draft.mode, blocker, heldBack: null, broad, conditionsChanged, counts }
}

// Why a pattern can't be used, or null if it can. Shared by the editor and the save route.
export function regexProblem(source: string): string | null {
  if (!source.trim()) return 'it is empty'
  const v = validateRegexGroup([source])
  if (v.lineIssues.length > 0) return v.lineIssues[0].message
  if (v.programTooLarge) return 'it is too complex'
  return null
}

export function isValidCondition(v: unknown): v is RuleCondition {
  if (typeof v !== 'object' || v === null) return false
  const c = v as Record<string, unknown>
  if (!has(RULE_FIELDS, c.field)) return false
  const field = c.field
  if (!(operatorsFor(field) as readonly unknown[]).includes(c.operator)) return false
  if (isRegexOperator(c.operator as RuleOperator)) {
    return typeof c.value === 'string' && c.value.trim().length > 0 && isValidRegexGroup([c.value])
  }
  switch (fieldKind(field)) {
    case 'text':
    case 'string':
      return typeof c.value === 'string' && c.value.trim().length > 0 && c.value.length <= RULE_LIMITS.textValue
    case 'numeric':
      return typeof c.value === 'number' && Number.isInteger(c.value) && c.value >= 0
    case 'boolean':
      return c.value === 0 || c.value === 1
  }
}

// A rule with no conditions must never match: it would report every post.
export function isValidGroups(v: unknown): v is RuleCondition[][] {
  if (!Array.isArray(v) || v.length === 0 || v.length > RULE_LIMITS.groups) return false
  return v.every((g) => Array.isArray(g) && g.length > 0 && g.length <= RULE_LIMITS.conditionsPerGroup && g.every(isValidCondition))
}

// What the worker extracts from a status; see server/timeline-scan/post-facts.ts.
export interface PostFacts {
  // normalizeForMatching'd text, content warning and poll options.
  text: string
  // The same text before normalizing, so a pattern written with accents still matches.
  original_text: string
  link_domains: string[]
  language: string | null
  account_domain: string | null
  links_count: number
  mentions_count: number
  hashtags_count: number
  media_count: number
  // Null when the status doesn't say: a condition on an unknown value never matches.
  account_age_days: number | null
  followers_count: number | null
  following_count: number | null
  statuses_count: number | null
  // 1 when a mentioned account is on the scanned instance.
  mentions_local_account: number
  has_content_warning: number
  has_poll: number
  is_bot: number
  has_avatar: number
  has_bio: number
}

function linksTo(domains: string[], target: string): boolean {
  return domains.some((d) => d === target || d.endsWith(`.${target}`))
}

// Compiled patterns, so a post doesn't recompile every rule. Cleared when it
// grows past what the rules in use could need.
const patternCache = new Map<string, RE2JS | null>()
const PATTERN_CACHE_MAX = 2000

function compiledPattern(source: string): RE2JS | null {
  let p = patternCache.get(source)
  if (p === undefined) {
    if (patternCache.size >= PATTERN_CACHE_MAX) patternCache.clear()
    p = compileRegexGroup([source])
    patternCache.set(source, p)
  }
  return p
}

// null when the pattern doesn't compile: such a condition never matches, either way round.
function testPattern(c: RuleCondition, test: (p: RE2JS) => boolean): boolean | null {
  const p = compiledPattern(String(c.value))
  return p ? test(p) : null
}

export function evaluateCondition(c: RuleCondition, facts: PostFacts): boolean {
  switch (c.field) {
    case 'text': {
      if (isRegexOperator(c.operator)) {
        const found = testPattern(c, (p) => p.test(facts.original_text) || p.test(facts.text))
        return found === null ? false : c.operator === 'matches' ? found : !found
      }
      // Whitespace collapsed like facts.text, so a pasted double space or newline still matches.
      const found = facts.text.includes(normalizeForMatching(String(c.value)).replace(/\s+/g, ' ').trim())
      return c.operator === 'contains' ? found : !found
    }
    case 'link_domain': {
      if (isRegexOperator(c.operator)) {
        const found = testPattern(c, (p) => facts.link_domains.some((d) => p.test(d)))
        return found === null ? false : c.operator === 'matches' ? found : !found
      }
      const found = linksTo(facts.link_domains, normalizeDomain(String(c.value)))
      return c.operator === 'contains' ? found : !found
    }
    case 'language':
    case 'account_domain': {
      if (isRegexOperator(c.operator)) {
        const found = testPattern(c, (p) => p.test(facts.account_domain ?? ''))
        return found === null ? false : c.operator === 'matches' ? found : !found
      }
      const equal = (facts[c.field] ?? '') === normalizeConditionValue(c.field, String(c.value))
      return c.operator === '=' ? equal : !equal
    }
  }
  const actual = facts[c.field]
  if (actual === null) return false
  const value = Number(c.value)
  switch (c.operator) {
    case '>': return actual > value
    case '<': return actual < value
    case '>=': return actual >= value
    case '<=': return actual <= value
    case '=': return actual === value
    case '!=': return actual !== value
    default: return false
  }
}

// Index of the first group that matches, or -1.
export function matchingGroup(groups: RuleCondition[][], facts: PostFacts): number {
  return groups.findIndex((g) => g.length > 0 && g.every((c) => evaluateCondition(c, facts)))
}

// Words and domains a group looks for in `text`, to highlight in a matched
// post. For a pattern, that's what it actually matched.
export function highlightTerms(group: RuleCondition[], text: string): string[] {
  return group.flatMap((c) => {
    if (c.field !== 'text' && c.field !== 'link_domain') return []
    if (c.operator === 'contains') return [String(c.value)]
    if (c.operator !== 'matches') return []
    const p = compiledPattern(String(c.value))
    return p ? matchAllRe2(p, text).filter((s) => s.trim().length > 0) : []
  })
}

// [start, end) ranges of `text` where any term occurs, compared the way
// evaluateCondition does: normalized, with whitespace runs as one space.
export function highlightRanges(text: string, terms: string[]): [number, number][] {
  let folded = ''
  const origin: number[] = []
  let i = 0
  for (const ch of text) {
    const piece = /\s/.test(ch) ? (folded.endsWith(' ') ? '' : ' ') : normalizeForMatching(ch)
    for (let k = 0; k < piece.length; k++) origin.push(i)
    folded += piece
    i += ch.length
  }
  origin.push(text.length)

  const ranges: [number, number][] = []
  for (const term of terms) {
    const needle = normalizeForMatching(term).replace(/\s+/g, ' ').trim()
    if (!needle) continue
    for (let at = folded.indexOf(needle); at !== -1; at = folded.indexOf(needle, at + needle.length)) {
      let end = origin[at + needle.length]
      while (end > origin[at] && /\s/.test(text[end - 1])) end--  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
      if (end > origin[at]) ranges.push([origin[at], end])
    }
  }
  ranges.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const r of ranges) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([...r])
  }
  return merged
}
