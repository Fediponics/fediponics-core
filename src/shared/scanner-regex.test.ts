import { describe, it, expect } from 'vitest'
import { RE2JS } from 're2js'
import {
  validateRegexLines, validateRegexGroup, isValidRegexGroup, compileRegexGroup, checkBreadth, matchAllRe2, resolveBreadthFields,
  MAX_REGEX_LINE_LENGTH, MAX_REGEX_LINES, BENIGN_SAMPLES_BY_FIELD,
} from './scanner-regex.js'

// Individually valid (compiles, under the length cap) and under
// MAX_REGEX_LINES, but the combined alternation exceeds
// MAX_REGEX_PROGRAM_SIZE — the shape validateRegexGroup's programTooLarge
// check exists to catch (verified empirically: programSize ~6051 > 5000).
const PROGRAM_TOO_LARGE_LINES = Array.from({ length: 30 }, (_, i) => `[a-z0-9]{1,100}${i}`)
import type { CustomKeywordGroupTargets } from './scanner-defaults.js'

const ALL_TARGETS: CustomKeywordGroupTargets = {
  displayName: true, bio: true, posts: true, username: true, email: true, inviteRequest: true, fields: true,
}

describe('validateRegexLines', () => {
  it('returns no issues for valid patterns', () => {
    expect(validateRegexLines(['casino', 'buy\\s+now', '[a-z]+deals'])).toEqual([])
  })

  it('reports a syntax error with its line number', () => {
    const issues = validateRegexLines(['casino', '[unterminated'])
    expect(issues).toHaveLength(1)
    expect(issues[0].line).toBe(1)
    expect(issues[0].message).toMatch(/missing closing/i)
  })

  it('rejects backreferences (RE2 cannot execute them in linear time)', () => {
    const issues = validateRegexLines(['(a)\\1'])
    expect(issues).toHaveLength(1)
  })

  it('rejects lookahead/lookbehind', () => {
    expect(validateRegexLines(['(?=foo)bar'])).toHaveLength(1)
    expect(validateRegexLines(['foo(?<=bar)'])).toHaveLength(1)
  })

  it('rejects a pattern past the length cap without compiling it', () => {
    const issues = validateRegexLines(['a'.repeat(MAX_REGEX_LINE_LENGTH + 1)])
    expect(issues).toHaveLength(1)
    expect(issues[0].message).toMatch(/too long/i)
  })

  it('reports one issue per bad line, preserving indices for mixed valid/invalid input', () => {
    const issues = validateRegexLines(['casino', '[bad', 'buy now', '(a)\\1'])
    expect(issues.map((i) => i.line)).toEqual([1, 3])
  })
})

describe('validateRegexGroup', () => {
  it('passes a small group of valid patterns', () => {
    const v = validateRegexGroup(['casino', 'buy\\s+now'])
    expect(v).toEqual({ lineIssues: [], tooManyLines: false, programTooLarge: false })
  })

  it('flags tooManyLines when the word list exceeds MAX_REGEX_LINES', () => {
    const lines = Array.from({ length: MAX_REGEX_LINES + 1 }, (_, i) => `word${i}`)
    const v = validateRegexGroup(lines)
    expect(v.tooManyLines).toBe(true)
  })

  it('still reports per-line syntax issues alongside tooManyLines', () => {
    const lines = [...Array.from({ length: MAX_REGEX_LINES }, (_, i) => `word${i}`), '[bad']
    const v = validateRegexGroup(lines)
    expect(v.tooManyLines).toBe(true)
    expect(v.lineIssues).toHaveLength(1)
  })

  it('does not check program size when there are line issues or too many lines', () => {
    const v = validateRegexGroup(['casino', '[bad'])
    expect(v.lineIssues).toHaveLength(1)
    expect(v.programTooLarge).toBe(false)
  })

  it('flags programTooLarge when every line is individually valid but the combined alternation is too complex', () => {
    const v = validateRegexGroup(PROGRAM_TOO_LARGE_LINES)
    expect(v.tooManyLines).toBe(false)
    expect(v.lineIssues).toEqual([])
    expect(v.programTooLarge).toBe(true)
  })
})

describe('isValidRegexGroup', () => {
  it('accepts a small group of valid patterns', () => {
    expect(isValidRegexGroup(['casino', 'buy\\s+now'])).toBe(true)
  })

  it('rejects a group with a syntax error', () => {
    expect(isValidRegexGroup(['casino', '[bad'])).toBe(false)
  })

  it('rejects a group over the line-count cap', () => {
    expect(isValidRegexGroup(Array.from({ length: MAX_REGEX_LINES + 1 }, (_, i) => `word${i}`))).toBe(false)
  })

  it('rejects a group whose combined pattern is too complex, even though every line compiles alone', () => {
    expect(isValidRegexGroup(PROGRAM_TOO_LARGE_LINES)).toBe(false)
    // Each line individually would still pass validateRegexLines — that's the whole point of this check.
    expect(validateRegexLines(PROGRAM_TOO_LARGE_LINES)).toEqual([])
  })
})

describe('compileRegexGroup', () => {
  it('compiles a single valid pattern', () => {
    const pattern = compileRegexGroup(['casino'])
    expect(pattern).not.toBeNull()
    expect(pattern!.test('visit the casino tonight')).toBe(true)
  })

  it('combines multiple lines as alternatives', () => {
    const pattern = compileRegexGroup(['casino', 'buy\\s+now'])!
    expect(pattern.test('buy   now')).toBe(true)
    expect(pattern.test('nothing here')).toBe(false)
  })

  it('is case-insensitive, matching how scored text is normalized', () => {
    const pattern = compileRegexGroup(['casino'])!
    expect(pattern.test('CASINO')).toBe(true)
  })

  it('skips an invalid line rather than failing the whole group', () => {
    const pattern = compileRegexGroup(['casino', '[unterminated'])!
    expect(pattern.test('casino')).toBe(true)
  })

  it('returns null when every line is invalid or blank', () => {
    expect(compileRegexGroup(['[unterminated'])).toBeNull()
    expect(compileRegexGroup(['', '   '])).toBeNull()
    expect(compileRegexGroup([])).toBeNull()
  })

  it('returns null when the combined pattern exceeds the program-size cap, even though every line is individually valid', () => {
    expect(compileRegexGroup(PROGRAM_TOO_LARGE_LINES)).toBeNull()
  })
})

describe('checkBreadth', () => {
  it('flags a pattern that matches (almost) any text, across every targeted field', () => {
    const pattern = RE2JS.compile('.*', RE2JS.CASE_INSENSITIVE)
    const report = checkBreadth(pattern, ALL_TARGETS)
    const totalSamples = Object.values(BENIGN_SAMPLES_BY_FIELD).reduce((n, s) => n + s.length, 0)
    expect(report.total).toBe(totalSamples)
    expect(report.matchedCount).toBe(totalSamples)
  })

  it('does not flag a narrow, specific pattern', () => {
    const pattern = compileRegexGroup(['casino\\s+bonus'])!
    const report = checkBreadth(pattern, ALL_TARGETS)
    expect(report.matchedCount).toBe(0)
  })

  it('only tests samples for the fields the group actually targets', () => {
    // A pattern shaped like a username would match plenty of usernames but
    // none of the bio-sentence samples: scoping to targets keeps that from
    // muddying the "matched N of total" count with irrelevant fields.
    const usernamePattern = compileRegexGroup(['^[a-z]+_[a-z]+$'])!
    const usernameOnly: CustomKeywordGroupTargets = { displayName: false, bio: false, posts: false, username: true, email: false }
    const report = checkBreadth(usernamePattern, usernameOnly)
    expect(report.total).toBe(BENIGN_SAMPLES_BY_FIELD.username.length)
    expect(report.matchedCount).toBeGreaterThan(0)
    expect(report.matches.every((m) => m.field === 'username')).toBe(true)
  })

  it('falls back to the displayName/bio/posts default when no field is targeted, and flags it as a fallback', () => {
    const pattern = compileRegexGroup(['casino'])!
    const noTargets: CustomKeywordGroupTargets = { displayName: false, bio: false, posts: false }
    const report = checkBreadth(pattern, noTargets)
    const expectedTotal = BENIGN_SAMPLES_BY_FIELD.displayName.length + BENIGN_SAMPLES_BY_FIELD.bio.length + BENIGN_SAMPLES_BY_FIELD.posts.length
    expect(report.total).toBe(expectedTotal)
    expect(report.fields).toEqual(['displayName', 'bio', 'posts'])
    expect(report.fieldsAreFallback).toBe(true)
  })

  it('reports the actually-tested fields and fieldsAreFallback: false for a normal, targeted group', () => {
    const pattern = compileRegexGroup(['casino'])!
    const bioOnly: CustomKeywordGroupTargets = { displayName: false, bio: true, posts: false }
    const report = checkBreadth(pattern, bioOnly)
    expect(report.fields).toEqual(['bio'])
    expect(report.fieldsAreFallback).toBe(false)
  })
})

describe('resolveBreadthFields', () => {
  it('returns just the checked fields when at least one is checked', () => {
    const targets: CustomKeywordGroupTargets = { displayName: false, bio: true, posts: false, username: true }
    expect(resolveBreadthFields(targets)).toEqual({ fields: ['bio', 'username'], fieldsAreFallback: false })
  })

  it('falls back to displayName/bio/posts when nothing is checked', () => {
    const targets: CustomKeywordGroupTargets = { displayName: false, bio: false, posts: false }
    expect(resolveBreadthFields(targets)).toEqual({ fields: ['displayName', 'bio', 'posts'], fieldsAreFallback: true })
  })
})

describe('matchAllRe2', () => {
  it('returns every matched substring', () => {
    const pattern = compileRegexGroup(['deal\\w*'])!
    expect(matchAllRe2(pattern, 'great deals, best dealer in town')).toEqual(['deals', 'dealer'])
  })

  it('returns an empty array when nothing matches', () => {
    const pattern = compileRegexGroup(['casino'])!
    expect(matchAllRe2(pattern, 'nothing suspicious here')).toEqual([])
  })
})
