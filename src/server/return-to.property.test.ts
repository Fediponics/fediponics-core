// Property tests: any return_to the guard accepts must resolve to our own
// origin, both on its own and in the redirect returnWithError builds.
import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { isSafeReturnTo } from './return-to.js'

const FRONTEND = 'https://app.example'

// Characters URL parsers treat specially, plus look-alikes browsers may normalise.
const tricky = fc.constantFrom(
  '/', '\\', ':', '@', '.', '%', '?', '#', ';', '&', '=', ' ', '\t', '\n', '\r', '\0',
  '∕', '⁄', '／', '＼', '。', '．', ' ', '​', '﻿',
  'e', 'v', 'i', 'l', 'h', 't', 'p', 's', 'x', '0', '2', '5', 'c', 'f',
  '%2f', '%5c', '%2e', '%09', '%00', '//', '/\\', '\\/', 'https:', 'javascript:', 'evil.com',
)
const path = fc.oneof(
  fc.string(),
  fc.array(tricky, { maxLength: 24 }).map(parts => parts.join('')),
  fc.array(tricky, { maxLength: 24 }).map(parts => '/' + parts.join('')),
)

describe('isSafeReturnTo — properties', () => {
  it('only accepts paths that resolve to our own origin', () => {
    fc.assert(fc.property(path, (p) => {
      fc.pre(isSafeReturnTo(p))
      expect(new URL(p, FRONTEND).origin).toBe(FRONTEND)
    }), { numRuns: 5000 })
  })

  it('keeps the error redirect on our own origin', () => {
    fc.assert(fc.property(path, (p) => {
      fc.pre(isSafeReturnTo(p))
      // Mirrors returnWithError in auth.ts.
      const url = new URL(p, FRONTEND)
      url.searchParams.set('auth_error', 'x')
      expect(new URL(`${FRONTEND}${url.pathname}${url.search}${url.hash}`).origin).toBe(FRONTEND)
    }), { numRuns: 5000 })
  })
})
