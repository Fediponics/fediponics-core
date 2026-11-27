// Property tests: every spelling of an address must get the same verdict, and
// the verdict must match the IANA special-purpose registry.
import net from 'net'
import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { isPrivateIp, isPrivateHost } from './ssrf.js'

const RUNS = { numRuns: 2000 }

// IANA IPv4 special-purpose ranges that are not globally reachable, plus multicast.
const NON_PUBLIC_V4: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]
const oracle = new net.BlockList()
for (const [addr, prefix] of NON_PUBLIC_V4) oracle.addSubnet(addr, prefix, 'ipv4')

const dotted = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
const toInt = (ip: string) => ip.split('.').reduce((acc, o) => acc * 256 + Number(o), 0)

// Uniform addresses rarely land on a range edge, so mix in each edge ±2.
const edges = NON_PUBLIC_V4.flatMap(([addr, prefix]) => {
  const start = toInt(addr)
  const end = start + 2 ** (32 - prefix) - 1
  return [-2, -1, 0, 1, 2].flatMap(d => [start + d, end + d])
}).filter(n => n >= 0 && n <= 0xffffffff)
const ipv4Int = fc.oneof(fc.integer({ min: 0, max: 0xffffffff }), fc.constantFrom(...edges))

function v6Spellings(n: number): string[] {
  const v4 = dotted(n)
  const hi = (n >>> 16).toString(16)
  const lo = (n & 0xffff).toString(16)
  const pad = (h: string) => h.padStart(4, '0').toUpperCase()
  return [
    `::ffff:${v4}`,
    `::ffff:${hi}:${lo}`,
    `0:0:0:0:0:ffff:${hi}:${lo}`,
    `0000:0000:0000:0000:0000:FFFF:${pad(hi)}:${pad(lo)}`,
    `::ffff:0:${v4}`,
    `64:ff9b::${v4}`,
    `64:ff9b::${hi}:${lo}`,
    `::${v4}`,
  ]
}

// Forms the WHATWG URL parser rewrites to dotted IPv4.
function v4UrlForms(n: number): string[] {
  const [a, b, c, d] = dotted(n).split('.').map(Number)
  return [
    String(n),
    `0x${n.toString(16)}`,
    [a, b, c, d].map(o => `0${o.toString(8)}`).join('.'),
    [a, b, c, d].map(o => `0x${o.toString(16)}`).join('.'),
    `${a}.${(b << 16) | (c << 8) | d}`,
    `${a}.${b}.${(c << 8) | d}`,
    `${dotted(n)}.`,
  ]
}

describe('isPrivateIp — properties', () => {
  it('matches the IANA special-purpose registry for every IPv4 address', () => {
    fc.assert(fc.property(ipv4Int, (n) => {
      expect(isPrivateIp(dotted(n))).toBe(oracle.check(dotted(n), 'ipv4'))
    }), RUNS)
  })

  it('gives an IPv4 address and its IPv6 embeddings the same verdict', () => {
    fc.assert(fc.property(ipv4Int, (n) => {
      const expected = isPrivateIp(dotted(n))
      for (const s of v6Spellings(n)) {
        expect(isPrivateIp(s), s).toBe(expected)
        expect(isPrivateIp(`${s}%eth0`), `${s}%eth0`).toBe(expected)
      }
    }), RUNS)
  })

  it('agrees with itself after the URL parser rewrites an IPv6 host', () => {
    fc.assert(fc.property(fc.ipV6(), (ip) => {
      const host = new URL(`http://[${ip}]/`).hostname
      expect(isPrivateHost(host), `${ip} -> ${host}`).toBe(isPrivateIp(ip))
    }), RUNS)
  })

  it('agrees with itself after the URL parser rewrites embedded IPv4 in IPv6 hosts', () => {
    fc.assert(fc.property(ipv4Int, (n) => {
      const expected = isPrivateIp(dotted(n))
      for (const s of v6Spellings(n)) {
        const host = new URL(`http://[${s}]/`).hostname
        expect(isPrivateHost(host), `${s} -> ${host}`).toBe(expected)
      }
    }), RUNS)
  })

  it('catches decimal, hex, octal and short IPv4 hosts once the URL parser normalises them', () => {
    fc.assert(fc.property(ipv4Int, (n) => {
      const expected = isPrivateIp(dotted(n))
      for (const form of v4UrlForms(n)) {
        const host = new URL(`http://${form}/`).hostname
        expect(host, form).toBe(dotted(n))
        expect(isPrivateHost(host), form).toBe(expected)
      }
    }), RUNS)
  })
})
