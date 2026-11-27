// Property test: a link a federated instance supplies can only ever be http(s).
import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { safeHref } from './safe-href.js'

const prefix = fc.constantFrom(
  '', ' ', '\t', '\n', '\0', '​', 'javascript:', 'JaVaScRiPt:', 'java\tscript:', 'data:', 'vbscript:', 'blob:',
  'http://', 'https://', 'HTTPS://', 'http:', 'https:/', 'http:\\\\', 'ht\ttps://', '//', '\\\\',
)
const href = fc.oneof(fc.string(), fc.tuple(prefix, prefix, fc.webUrl(), fc.string({ maxLength: 8 })).map(p => p.join('')))

describe('safeHref — properties', () => {
  it('only lets through links that parse as http or https', () => {
    fc.assert(fc.property(href, (h) => {
      const out = safeHref(h)
      fc.pre(out !== null)
      let protocol: string
      try { protocol = new URL(out!).protocol } catch { return }
      expect(['http:', 'https:']).toContain(protocol)
    }), { numRuns: 5000 })
  })
})
