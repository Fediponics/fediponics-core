import { describe, it, expect } from 'vitest'
import { parseSseEvent } from './sseEvent.ts'

describe('parseSseEvent', () => {
  it('parses a well-formed JSON payload', () => {
    expect(parseSseEvent('{"_type":"scanner_state","enabled":true}')).toEqual({ _type: 'scanner_state', enabled: true })
  })

  it('returns null for malformed JSON instead of throwing', () => {
    expect(parseSseEvent('not json')).toBeNull()
  })
})
