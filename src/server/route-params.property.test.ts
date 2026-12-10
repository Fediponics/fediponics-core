// Property tests: an id the guard accepts lands in the upstream path exactly
// as written, never rewritten by URL parsing.
import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { safeMastodonId, InvalidIdError } from './route-params.js'

const tricky = fc.constantFrom(
  '.', '..', '/', '\\', '%', '%2e', '%2f', '%2E%2E', '?', '#', ';', ' ', '\t', '\n', '\0', '．', '／', 'a', 'Z', '0', '9', '_', '-',
)
const id = fc.oneof(fc.string(), fc.array(tricky, { maxLength: 12 }).map(p => p.join('')))

function accepted(s: string): boolean {
  try {
    safeMastodonId(s)
    return true
  } catch (err) {
    expect(err).toBeInstanceOf(InvalidIdError)
    return false
  }
}

describe('safeMastodonId — properties', () => {
  it('only accepts ids that survive URL parsing unchanged', () => {
    fc.assert(fc.property(id, (s) => {
      fc.pre(accepted(s))
      for (const path of [`/api/v1/statuses/${s}`, `/api/v1/admin/accounts/${s}/action`]) {
        expect(new URL(`https://h.example${path}`).pathname).toBe(path)
      }
    }), { numRuns: 5000 })
  })

  it('rejects anything else with InvalidIdError, never another error', () => {
    fc.assert(fc.property(id, (s) => { accepted(s) }), { numRuns: 5000 })
  })

  it('accepts real Mastodon snowflake ids and fork flake ids', () => {
    fc.assert(fc.property(
      fc.oneof(fc.bigInt({ min: 1n, max: 2n ** 63n - 1n }).map(String), fc.stringMatching(/^[A-Za-z0-9]{18}$/)),
      (s) => { expect(safeMastodonId(s)).toBe(s) },
    ))
  })
})
