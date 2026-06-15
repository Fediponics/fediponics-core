import { describe, it, expect } from 'vitest'
import { highlightParts, sectionMatchesFilter } from './scoringFilter.ts'

describe('highlightParts', () => {
  it('returns single non-highlighted segment when filter is absent', () => {
    expect(highlightParts('hello world', '')).toEqual([{ text: 'hello world', highlighted: false }])
  })

  it('returns single non-highlighted segment when filter is one char (too short)', () => {
    expect(highlightParts('hello world', 'h')).toEqual([{ text: 'hello world', highlighted: false }])
  })

  it('returns single non-highlighted segment when no match', () => {
    expect(highlightParts('hello world', 'xyz')).toEqual([{ text: 'hello world', highlighted: false }])
  })

  it('highlights a match at the start', () => {
    expect(highlightParts('hello world', 'hel')).toEqual([
      { text: 'hel', highlighted: true },
      { text: 'lo world', highlighted: false },
    ])
  })

  it('highlights a match in the middle', () => {
    expect(highlightParts('hello world', 'lo')).toEqual([
      { text: 'hel', highlighted: false },
      { text: 'lo', highlighted: true },
      { text: ' world', highlighted: false },
    ])
  })

  it('highlights a match at the end', () => {
    expect(highlightParts('hello world', 'rld')).toEqual([
      { text: 'hello wo', highlighted: false },
      { text: 'rld', highlighted: true },
    ])
  })

  it('highlights all occurrences when there are multiple', () => {
    expect(highlightParts('ababab', 'ab')).toEqual([
      { text: 'ab', highlighted: true },
      { text: 'ab', highlighted: true },
      { text: 'ab', highlighted: true },
    ])
  })

  it('highlights multiple non-adjacent occurrences', () => {
    expect(highlightParts('foo bar foo', 'foo')).toEqual([
      { text: 'foo', highlighted: true },
      { text: ' bar ', highlighted: false },
      { text: 'foo', highlighted: true },
    ])
  })

  it('returns single highlighted segment for full match', () => {
    expect(highlightParts('spam', 'spam')).toEqual([{ text: 'spam', highlighted: true }])
  })

  it('is case-insensitive and preserves original casing in output', () => {
    expect(highlightParts('Hello World', 'hello')).toEqual([
      { text: 'Hello', highlighted: true },
      { text: ' World', highlighted: false },
    ])
  })


})

describe('sectionMatchesFilter', () => {
  it('returns false when filter is empty', () => {
    expect(sectionMatchesFilter('Username signals', [], '')).toBe(false)
  })

  it('returns false when filter is one char (too short)', () => {
    expect(sectionMatchesFilter('Username signals', [], 'u')).toBe(false)
  })

  it('matches on section title', () => {
    expect(sectionMatchesFilter('Username signals', [], 'username')).toBe(true)
  })

  it('matches on signal label', () => {
    const sigs = [{ label: 'Trailing digits', desc: 'some desc' }]
    expect(sectionMatchesFilter('Username signals', sigs, 'trailing')).toBe(true)
  })

  it('matches on signal desc', () => {
    const sigs = [{ label: 'Some signal', desc: 'UUID or hex string' }]
    expect(sectionMatchesFilter('Other section', sigs, 'hex')).toBe(true)
  })

  it('returns false when nothing matches', () => {
    const sigs = [{ label: 'Some signal', desc: 'some description' }]
    expect(sectionMatchesFilter('Test section', sigs, 'zzz')).toBe(false)
  })

  it('is case-insensitive', () => {
    expect(sectionMatchesFilter('Username Signals', [], 'USERNAME')).toBe(true)
  })

  it('handles signals without desc', () => {
    const sigs = [{ label: 'Some signal' }]
    expect(sectionMatchesFilter('Test section', sigs, 'some')).toBe(true)
  })

  it('trims filter whitespace before matching', () => {
    expect(sectionMatchesFilter('Username signals', [], '  username  ')).toBe(true)
  })

  it('returns false with empty signals array and non-matching title', () => {
    expect(sectionMatchesFilter('Activity signals', [], 'username')).toBe(false)
  })
})
