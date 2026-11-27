// Property test: a URL the scanner follows with the admin token, such as a
// Link-header "next" an instance sends, must stay on that instance.
import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { isOnInstance } from './mastodon-instance.js'

const tricky = fc.constantFrom(
  '/', '\\', '@', ':', '.', '..', '%', '%2f', '%40', '?', '#', ' ', '\t', '\n', 'evil.com', ':443', ':8443', 'api', 'v1',
)
const junk = fc.array(tricky, { maxLength: 10 }).map(p => p.join(''))
const instance = fc.tuple(fc.domain(), fc.constantFrom('', ':8443'))
  .map(([host, port]) => `https://${new URL(`https://${host}`).hostname}${port}`)

describe('isOnInstance — properties', () => {
  it('only accepts URLs whose origin is the instance', () => {
    const candidate = fc.tuple(instance, junk, fc.domain()).chain(([inst, j, other]) => fc.tuple(
      fc.constant(inst),
      fc.constantFrom(`${inst}${j}`, `${inst}/${j}`, `${inst}${j}${other}`, `https://${other}${j}`, `${inst}@${other}/${j}`, `${inst}.${other}/${j}`),
    ))
    fc.assert(fc.property(candidate, ([inst, url]) => {
      fc.pre(isOnInstance(url, inst))
      let origin: string
      try { origin = new URL(url).origin } catch { return }
      expect(origin).toBe(inst)
    }), { numRuns: 5000 })
  })

  it('accepts the instance\'s own API paths', () => {
    fc.assert(fc.property(instance, fc.integer({ min: 1 }), (inst, maxId) => {
      expect(isOnInstance(`${inst}/api/v1/admin/accounts?max_id=${maxId}`, inst)).toBe(true)
    }))
  })
})
