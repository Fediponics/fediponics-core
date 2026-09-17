import { describe, it, expect } from 'vitest'
import { parseSseEvent, isIftasPendingCountEvent } from './sseEvent.ts'

describe('parseSseEvent', () => {
  it('parses a well-formed JSON payload', () => {
    expect(parseSseEvent('{"_type":"scanner_state","enabled":true}')).toEqual({ _type: 'scanner_state', enabled: true })
  })

  it('returns null for malformed JSON instead of throwing', () => {
    expect(parseSseEvent('not json')).toBeNull()
  })
})

describe('isIftasPendingCountEvent', () => {
  it('recognizes a well-formed iftas_pending_count event', () => {
    expect(isIftasPendingCountEvent({ _type: 'iftas_pending_count', count: 3 })).toBe(true)
  })

  it('rejects a different _type', () => {
    expect(isIftasPendingCountEvent({ _type: 'scanner_state', count: 3 })).toBe(false)
  })

  it('rejects a non-number count', () => {
    expect(isIftasPendingCountEvent({ _type: 'iftas_pending_count', count: '3' })).toBe(false)
  })

  it('rejects null', () => {
    expect(isIftasPendingCountEvent(null)).toBe(false)
  })
})
