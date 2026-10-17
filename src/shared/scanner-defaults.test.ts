import { describe, it, expect } from 'vitest'
import { interpolateActionMessage, isCountryEntryArray, isFraudBandArray, isUnconfirmedEmailBandArray, MAX_UNCONFIRMED_EMAIL_BANDS, isDomainAgeBandArray, MAX_DOMAIN_AGE_BANDS, isIpCountBandArray, MAX_IP_COUNT_BANDS, MAX_IP_WINDOW_HOURS, DEFAULT_IP_COUNT_BANDS, DEFAULT_COUNTRY_COUNT_BANDS, formatWindowHours, formatSignedScore } from './scanner-defaults.js'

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
  it('rejects score below -100', () => {
    expect(isCountryEntryArray([{ code: 'US', score: -101 }])).toBe(false)
  })
  it('rejects score above 100', () => {
    expect(isCountryEntryArray([{ code: 'US', score: 101 }])).toBe(false)
  })
  it('rejects non-number score', () => {
    expect(isCountryEntryArray([{ code: 'US', score: '50' }])).toBe(false)
  })
  it('accepts a zero score (neutral)', () => {
    expect(isCountryEntryArray([{ code: 'US', score: 0 }])).toBe(true)
  })
  it('accepts a negative score (real-person signal)', () => {
    expect(isCountryEntryArray([{ code: 'US', score: -20 }])).toBe(true)
  })
  it('accepts score at the minimum boundary (-100)', () => {
    expect(isCountryEntryArray([{ code: 'US', score: -100 }])).toBe(true)
  })
  it('accepts score at the maximum boundary (100)', () => {
    expect(isCountryEntryArray([{ code: 'US', score: 100 }])).toBe(true)
  })
})

describe('formatSignedScore', () => {
  it('prefixes a positive score with +', () => {
    expect(formatSignedScore(20)).toBe('+20')
  })
  it('prefixes a zero score with + (neutral, not negative)', () => {
    expect(formatSignedScore(0)).toBe('+0')
  })
  it('does not double up the sign on a negative score', () => {
    expect(formatSignedScore(-20)).toBe('-20')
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

describe('isUnconfirmedEmailBandArray', () => {
  it('accepts a valid array', () => {
    expect(isUnconfirmedEmailBandArray([{ hours: 72, score: 15 }])).toBe(true)
  })
  it('accepts an empty array', () => {
    expect(isUnconfirmedEmailBandArray([])).toBe(true)
  })
  it('rejects null', () => {
    expect(isUnconfirmedEmailBandArray(null)).toBe(false)
  })
  it('rejects a non-array', () => {
    expect(isUnconfirmedEmailBandArray({ hours: 72, score: 15 })).toBe(false)
  })
  it('rejects hours below 1', () => {
    expect(isUnconfirmedEmailBandArray([{ hours: 0, score: 15 }])).toBe(false)
  })
  it('rejects hours above 720', () => {
    expect(isUnconfirmedEmailBandArray([{ hours: 721, score: 15 }])).toBe(false)
  })
  it('accepts an array at the max tier count', () => {
    const bands = Array.from({ length: MAX_UNCONFIRMED_EMAIL_BANDS }, (_, i) => ({ hours: i + 1, score: 10 }))
    expect(isUnconfirmedEmailBandArray(bands)).toBe(true)
  })
  it('rejects an array over the max tier count', () => {
    const bands = Array.from({ length: MAX_UNCONFIRMED_EMAIL_BANDS + 1 }, (_, i) => ({ hours: i + 1, score: 10 }))
    expect(isUnconfirmedEmailBandArray(bands)).toBe(false)
  })
})

describe('isDomainAgeBandArray', () => {
  it('accepts valid bands and an empty list', () => {
    expect(isDomainAgeBandArray([{ days: 30, score: 25 }])).toBe(true)
    expect(isDomainAgeBandArray([])).toBe(true)
  })
  it('rejects non-arrays and out-of-range values', () => {
    expect(isDomainAgeBandArray(null)).toBe(false)
    expect(isDomainAgeBandArray([{ days: 0, score: 5 }])).toBe(false)
    expect(isDomainAgeBandArray([{ days: 3651, score: 5 }])).toBe(false)
    expect(isDomainAgeBandArray([{ days: 30, score: 0 }])).toBe(false)
    expect(isDomainAgeBandArray([{ days: 30, score: 101 }])).toBe(false)
    expect(isDomainAgeBandArray([{ days: '30', score: 5 }])).toBe(false)
  })
  it('caps the number of tiers', () => {
    const bands = Array.from({ length: MAX_DOMAIN_AGE_BANDS + 1 }, (_, i) => ({ days: i + 1, score: 5 }))
    expect(isDomainAgeBandArray(bands)).toBe(false)
  })
})

describe('isIpCountBandArray', () => {
  it('accepts valid bands and an empty list', () => {
    expect(isIpCountBandArray([{ count: 3, score: 10 }])).toBe(true)
    expect(isIpCountBandArray([])).toBe(true)
  })
  it('rejects non-arrays and out-of-range values', () => {
    expect(isIpCountBandArray(null)).toBe(false)
    expect(isIpCountBandArray([{ count: 1, score: 5 }])).toBe(false)
    expect(isIpCountBandArray([{ count: 101, score: 5 }])).toBe(false)
    expect(isIpCountBandArray([{ count: 3, score: 0 }])).toBe(false)
    expect(isIpCountBandArray([{ count: 3, score: 101 }])).toBe(false)
    expect(isIpCountBandArray([{ count: '3', score: 5 }])).toBe(false)
  })
  it('accepts an optional whole-hour window up to the max', () => {
    expect(isIpCountBandArray([{ count: 4, withinHours: 1, score: 25 }])).toBe(true)
    expect(isIpCountBandArray([{ count: 4, withinHours: MAX_IP_WINDOW_HOURS, score: 25 }])).toBe(true)
    expect(isIpCountBandArray([{ count: 4, withinHours: 0, score: 25 }])).toBe(false)
    expect(isIpCountBandArray([{ count: 4, withinHours: 1.5, score: 25 }])).toBe(false)
    expect(isIpCountBandArray([{ count: 4, withinHours: MAX_IP_WINDOW_HOURS + 1, score: 25 }])).toBe(false)
    expect(isIpCountBandArray([{ count: 4, withinHours: null, score: 25 }])).toBe(false)
  })
  it('accepts the default bands', () => {
    expect(isIpCountBandArray(DEFAULT_IP_COUNT_BANDS)).toBe(true)
    expect(isIpCountBandArray(DEFAULT_COUNTRY_COUNT_BANDS)).toBe(true)
  })
  it('caps the number of tiers', () => {
    const bands = Array.from({ length: MAX_IP_COUNT_BANDS + 1 }, (_, i) => ({ count: i + 2, score: 5 }))
    expect(isIpCountBandArray(bands)).toBe(false)
  })
})

describe('formatWindowHours', () => {
  it('shows whole days from 48h up, hours otherwise', () => {
    expect(formatWindowHours(1)).toBe('1h')
    expect(formatWindowHours(24)).toBe('24h')
    expect(formatWindowHours(36)).toBe('36h')
    expect(formatWindowHours(72)).toBe('3d')
    expect(formatWindowHours(720)).toBe('30d')
  })
})
