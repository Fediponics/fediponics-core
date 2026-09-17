// Custom keyword groups can optionally treat each line as a regex pattern
// instead of a literal phrase. Compiled with RE2 (via re2js), not the native
// `RegExp` engine: RE2 guarantees linear-time matching by construction (no
// backtracking), so a pathological pattern can slow a match down but can
// never hang it: the classic ReDoS class of bug is structurally impossible
// here, not just discouraged. The tradeoff is a restricted syntax: RE2
// rejects backreferences and lookahead/lookbehind at compile time (both
// visible below as ordinary syntax errors).
import { RE2JS } from 're2js'
import type { CustomKeywordGroupTargets } from './scanner-defaults.js'

// A compiled pattern is one of two engines: literal keyword lists stay on
// the native RegExp fast path (already safe: the words are escaped), while
// regex-mode custom groups run on RE2. Callers branch on `kind`.
export type CompiledKeywordPattern =
  | { kind: 'native'; value: RegExp }
  | { kind: 're2'; value: RE2JS }

export function matchAllRe2(pattern: RE2JS, text: string): string[] {
  return [...pattern.matchAll(text)].map((m) => m[0])
}

// Generous but bounded: long enough for any real keyword pattern, short
// enough that a combined alternation of MAX_REGEX_LINES patterns can't grow
// into something absurd to store/compile.
export const MAX_REGEX_LINE_LENGTH = 200
export const MAX_REGEX_LINES = 30
// RE2's own "approximate cost" metric for a compiled program (see
// RE2JS.programSize docs). Simple alternations of short keyword patterns
// land in the tens; this caps runaway memory use from a deeply nested or
// very long combined pattern, independent of matching speed (which RE2
// already bounds).
export const MAX_REGEX_PROGRAM_SIZE = 5000

export interface RegexLineIssue {
  line: number  // 0-indexed line number within the group's word list
  source: string
  message: string
}

function compileOne(source: string): RE2JS {
  return RE2JS.compile(source, RE2JS.CASE_INSENSITIVE)
}

// Per-line syntax validation for the editor: one issue per line that fails
// to compile or exceeds the length cap, in line order.
export function validateRegexLines(lines: string[]): RegexLineIssue[] {
  const issues: RegexLineIssue[] = []
  lines.forEach((source, line) => {
    if (source.length > MAX_REGEX_LINE_LENGTH) {
      issues.push({ line, source, message: `Pattern is too long (max ${MAX_REGEX_LINE_LENGTH} characters)` })
      return
    }
    try {
      compileOne(source)
    } catch (e) {
      issues.push({ line, source, message: e instanceof Error ? e.message : String(e) })
    }
  })
  return issues
}

// Combines already-syntactically-valid, non-empty pattern sources into one
// alternation and compiles it. No size gating here; callers decide what to
// do with the result (compileRegexGroup applies the program-size cap;
// validateRegexGroup reports it as an issue instead of hiding the group).
function combine(validSources: string[]): RE2JS | null {
  if (!validSources.length) return null
  try {
    return compileOne(validSources.map((s) => `(?:${s})`).join('|'))
  } catch {
    return null
  }
}

// Combines valid lines into one alternation and compiles it. Lines that fail
// to validate (syntax error, too long) are silently skipped rather than
// failing the whole group; the editor's job is to surface those via
// validateRegexGroup before save; this is the scan-time path, which should
// degrade gracefully rather than go blind on one bad line. Returns null when
// nothing valid remains, or when the combined pattern exceeds the program-size
// cap.
export function compileRegexGroup(lines: string[]): RE2JS | null {
  const validSources = lines
    .slice(0, MAX_REGEX_LINES)
    .filter((s) => s.trim().length > 0 && s.length <= MAX_REGEX_LINE_LENGTH)
    .filter((s) => {
      try { compileOne(s); return true } catch { return false }
    })
  const compiled = combine(validSources)
  return compiled && compiled.programSize() <= MAX_REGEX_PROGRAM_SIZE ? compiled : null
}

export interface RegexGroupValidation {
  lineIssues: RegexLineIssue[]
  tooManyLines: boolean
  // Only meaningful once tooManyLines is false and lineIssues is empty:
  // every individual line compiles, but the combined alternation is still
  // too large. Checked separately from per-line issues because
  // compileRegexGroup would otherwise silently drop the whole group at scan
  // time (scanner-scoring-options.ts) with nothing surfaced to the admin.
  programTooLarge: boolean
}

// Full pre-save validation for a regex-mode group's word list: the
// MAX_REGEX_LINES cap, per-line syntax/length issues, and combined
// program-size. Used by both the editor (to explain why a pattern can't be
// tested) and the server-side save gate (isValidCustomKeywordGroups), so the
// two can never disagree about what's acceptable to store.
export function validateRegexGroup(lines: string[]): RegexGroupValidation {
  const tooManyLines = lines.length > MAX_REGEX_LINES
  const lineIssues = validateRegexLines(lines)
  let programTooLarge = false
  if (!tooManyLines && lineIssues.length === 0) {
    const compiled = combine(lines.filter((s) => s.trim().length > 0))
    programTooLarge = compiled !== null && compiled.programSize() > MAX_REGEX_PROGRAM_SIZE
  }
  return { lineIssues, tooManyLines, programTooLarge }
}

// Convenience boolean for callers (like isValidCustomKeywordGroups) that
// just need a pass/fail, not the itemized reasons.
export function isValidRegexGroup(lines: string[]): boolean {
  const v = validateRegexGroup(lines)
  return !v.tooManyLines && v.lineIssues.length === 0 && !v.programTooLarge
}

// Short, realistic, non-spam examples: one shape per field a group can
// target, since what "ordinary text" looks like differs a lot between a
// username and a bio. Run against every regex-mode group (scoped to the
// fields it's actually configured to scan) so an overly broad pattern
// (`.*`, a bare wildcard, a one-letter alternation) gets flagged before it
// ever silences a real account, without the admin having to think up their
// own test text.
export const BENIGN_SAMPLES_BY_FIELD: Record<keyof CustomKeywordGroupTargets, string[]> = {
  displayName: ['Alice Johnson', 'Sam · he/him', 'Dr. Maria Garcia', 'Coach Mike 🌱', 'J. Chen'],
  bio: [
    "Hi, I'm a software engineer who loves hiking and photography.",
    'Cat mom, coffee addict, occasional watercolor painter. she/her.',
    'Just here to talk about books and video games.',
    'PhD student studying marine biology. Ocean lover.',
    'Dad of two, into woodworking and bad puns.',
    'Local news reporter. Views are my own.',
  ],
  posts: [
    "Finally finished that hiking trail I've been putting off for months!",
    'Anyone else watching the game tonight?',
    'New blog post is up, link in bio.',
    'Rainy day, perfect for reading on the porch.',
  ],
  username: ['alicejohnson', 'sam_writes', 'mgarcia88', 'coach_mike', 'j_chen_art'],
  email: ['alice.johnson@gmail.com', 'sam.writes@outlook.com', 'mgarcia88@yahoo.com', 'coach.mike@proton.me'],
  inviteRequest: [
    'Found this instance through a friend, excited to join the community!',
    'Interested in the local music scene here.',
    'A colleague recommended this instance to me.',
  ],
  fields: ['Pronouns: she/her', 'Website: alice.dev', 'Location: Portland, OR', 'GitHub: github.com/samwrites'],
}

export interface BreadthMatch {
  field: keyof CustomKeywordGroupTargets
  sample: string
}

export interface BreadthReport {
  matchedCount: number
  total: number
  matches: BreadthMatch[]
  // Fields the check actually ran against, in the order tested. Equal to the
  // group's own checked targets, unless none are checked (see fieldsAreFallback).
  fields: (keyof CustomKeywordGroupTargets)[]
  // True when no target field was checked: the server itself doesn't treat
  // that as "match nothing": getTargetMatcher falls back to scanning
  // display name + bio + posts (see profileTextRaw in
  // scanner-scoring-account.ts), so the check mirrors that fallback rather
  // than silently reporting zero samples tested.
  fieldsAreFallback: boolean
}

// Which fields' sample corpora a breadth check (or the "view samples" UI)
// should use for a group's targets: split out from checkBreadth so the
// editor can show the admin which fields it's testing against without
// needing a compiled pattern first (e.g. while a syntax error is still
// being fixed).
export function resolveBreadthFields(targets: CustomKeywordGroupTargets): { fields: (keyof CustomKeywordGroupTargets)[]; fieldsAreFallback: boolean } {
  const fields = (Object.keys(BENIGN_SAMPLES_BY_FIELD) as (keyof CustomKeywordGroupTargets)[])
    .filter((f) => targets[f])
  return fields.length
    ? { fields, fieldsAreFallback: false }
    : { fields: ['displayName', 'bio', 'posts'], fieldsAreFallback: true }
}

// Reports how many of the benign samples for the group's targeted fields a
// compiled pattern matches: a pattern aimed at usernames is only tested
// against sample usernames, not full bio sentences it will never actually
// run against. Falls back to the bio/displayName/posts default when no
// field is targeted, mirroring the server's own targets fallback. Samples
// are lowercased the same way scoring normalizes account text, so results
// reflect what actually happens at scan time.
export function checkBreadth(pattern: RE2JS, targets: CustomKeywordGroupTargets): BreadthReport {
  const { fields: activeFields, fieldsAreFallback } = resolveBreadthFields(targets)

  const matches: BreadthMatch[] = []
  let total = 0
  for (const field of activeFields) {
    for (const sample of BENIGN_SAMPLES_BY_FIELD[field]) {
      total++
      if (pattern.test(sample.toLowerCase())) matches.push({ field, sample })
    }
  }
  return { matchedCount: matches.length, total, matches, fields: activeFields, fieldsAreFallback }
}
