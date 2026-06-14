import { describe, it, expect } from 'vitest'
import { interpolateActionMessage, isCountryEntryArray, isFraudBandArray } from './scanner-defaults.js'

describe('interpolateActionMessage', () => {
  it('substitutes {{username}}', () => {
    expect(interpolateActionMessage('Hi @{{username}}!', { username: 'alice' }))
      .toBe('Hi @alice!')
  })

  it('replaces every occurrence', () => {
    expect(interpolateActionMessage('{{username}}/{{username}}', { username: 'bob' }))
      .toBe('bob/bob')
  })

  it('leaves unknown variables intact (does not silently strip user text)', () => {
    expect(interpolateActionMessage('hello {{score}} {{reasons}}', { username: 'x' }))
      .toBe('hello {{score}} {{reasons}}')
  })

  it('returns the template unchanged when no variables are present', () => {
    expect(interpolateActionMessage('plain text', { username: 'x' }))
      .toBe('plain text')
  })
})

describe('isCountryEntryArray', () => {
  it('accepts a valid array', () => {
    expect(isCountryEntryArray([{ code: 'US', score: 50 }])).toBe(true)
  })
  it('accepts an empty array', () => {
    expect(isCountryEntryArray([])).toBe(true)
  })
  it('rejects null', () => {
    expect(isCountryEntryArray(null)).toBe(false)
  })
  it('rejects a non-array value', () => {
    expect(isCountryEntryArray({ code: 'US', score: 50 })).toBe(false)
  })
  it('rejects a null entry inside the array', () => {
    expect(isCountryEntryArray([null])).toBe(false)
  })
  it('rejects lowercase country code', () => {
    expect(isCountryEntryArray([{ code: 'us', score: 50 }])).toBe(false)
  })
  it('rejects a three-letter country code', () => {
    expect(isCountryEntryArray([{ code: 'USA', score: 50 }])).toBe(false)
  })
  it('rejects score below 1', () => {
    expect(isCountryEntryArray([{ code: 'US', score: 0 }])).toBe(false)
  })
  it('rejects score above 100', () => {
    expect(isCountryEntryArray([{ code: 'US', score: 101 }])).toBe(false)
  })
  it('rejects non-number score', () => {
    expect(isCountryEntryArray([{ code: 'US', score: '50' }])).toBe(false)
  })
  it('accepts score at the minimum boundary (1)', () => {
    expect(isCountryEntryArray([{ code: 'US', score: 1 }])).toBe(true)
  })
  it('accepts score at the maximum boundary (100)', () => {
    expect(isCountryEntryArray([{ code: 'US', score: 100 }])).toBe(true)
  })
})

describe('isFraudBandArray', () => {
  it('accepts a valid array', () => {
    expect(isFraudBandArray([{ threshold: 85, score: 35 }])).toBe(true)
  })
  it('accepts an empty array', () => {
    expect(isFraudBandArray([])).toBe(true)
  })
  it('rejects null', () => {
    expect(isFraudBandArray(null)).toBe(false)
  })
  it('rejects a non-array', () => {
    expect(isFraudBandArray({ threshold: 85, score: 35 })).toBe(false)
  })
  it('rejects a null entry inside the array', () => {
    expect(isFraudBandArray([null])).toBe(false)
  })
  it('rejects threshold below 0', () => {
    expect(isFraudBandArray([{ threshold: -1, score: 10 }])).toBe(false)
  })
  it('rejects threshold above 100', () => {
    expect(isFraudBandArray([{ threshold: 101, score: 10 }])).toBe(false)
  })
  it('rejects score below 0', () => {
    expect(isFraudBandArray([{ threshold: 85, score: -1 }])).toBe(false)
  })
  it('rejects score above 100', () => {
    expect(isFraudBandArray([{ threshold: 85, score: 101 }])).toBe(false)
  })
  it('rejects non-number threshold', () => {
    expect(isFraudBandArray([{ threshold: '85', score: 10 }])).toBe(false)
  })
  it('accepts threshold at the minimum boundary (0)', () => {
    expect(isFraudBandArray([{ threshold: 0, score: 10 }])).toBe(true)
  })
  it('accepts threshold at the maximum boundary (100)', () => {
    expect(isFraudBandArray([{ threshold: 100, score: 10 }])).toBe(true)
  })
  it('accepts score at the minimum boundary (0)', () => {
    expect(isFraudBandArray([{ threshold: 85, score: 0 }])).toBe(true)
  })
  it('accepts score at the maximum boundary (100)', () => {
    expect(isFraudBandArray([{ threshold: 85, score: 100 }])).toBe(true)
  })
})
