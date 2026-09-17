import { describe, expect, it, vi, beforeEach } from 'vitest'
import { safeJsonParse, isStringArray } from './json-helpers.js'

const captureException = vi.fn()
vi.mock('@sentry/node', () => ({ captureException: (...args: unknown[]) => captureException(...args) }))

const isNumberArray = (v: unknown): v is number[] => Array.isArray(v) && v.every((n) => typeof n === 'number')

describe('safeJsonParse', () => {
  beforeEach(() => {
    captureException.mockClear()
  })

  it('parses and returns valid JSON that passes the validator', () => {
    const out = safeJsonParse('["a","b"]', isStringArray, 'field')
    expect(out).toEqual(['a', 'b'])
  })

  it('returns null for falsy raw input without touching Sentry', () => {
    expect(safeJsonParse(null, isStringArray, 'field')).toBeNull()
    expect(safeJsonParse(undefined, isStringArray, 'field')).toBeNull()
    expect(safeJsonParse('', isStringArray, 'field')).toBeNull()
    // Empty/absent columns are the normal case, not corruption — must not report.
    expect(captureException).not.toHaveBeenCalled()
  })

  it('returns null and reports to Sentry when the JSON is malformed', () => {
    expect(safeJsonParse('{not valid json', isStringArray, 'field')).toBeNull()
    expect(captureException).toHaveBeenCalledTimes(1)
  })

  it('returns null and reports to Sentry when the shape fails the validator', () => {
    // Valid JSON, wrong shape: an array of numbers where a string[] was expected.
    expect(safeJsonParse('[1,2,3]', isStringArray, 'field')).toBeNull()
    expect(captureException).toHaveBeenCalledTimes(1)
  })

  it('honors an arbitrary validator (parses number[] but rejects string[])', () => {
    expect(safeJsonParse('[1,2,3]', isNumberArray, 'nums')).toEqual([1, 2, 3])
    expect(safeJsonParse('["1","2"]', isNumberArray, 'nums')).toBeNull()
  })

  it('does not crash serializing a large parsed value into the shape-mismatch report', () => {
    const big = JSON.stringify(Array.from({ length: 500 }, (_, i) => i)) // number[], fails isStringArray
    expect(safeJsonParse(big, isStringArray, 'field')).toBeNull()
    expect(captureException).toHaveBeenCalledTimes(1)
  })
})

describe('isStringArray', () => {
  it('accepts an empty array and an all-string array', () => {
    expect(isStringArray([])).toBe(true)
    expect(isStringArray(['a', 'b', ''])).toBe(true)
  })

  it('rejects non-arrays', () => {
    expect(isStringArray('a')).toBe(false)
    expect(isStringArray({ 0: 'a' })).toBe(false)
    expect(isStringArray(null)).toBe(false)
    expect(isStringArray(undefined)).toBe(false)
  })

  it('rejects an array with any non-string element', () => {
    expect(isStringArray(['a', 1])).toBe(false)
    expect(isStringArray(['a', null])).toBe(false)
    expect(isStringArray([['a']])).toBe(false)
  })
})
