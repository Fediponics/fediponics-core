import dns from 'dns/promises'
import dnsCb from 'dns'
import type { LookupAddress } from 'dns'
import net from 'net'
import { Agent, buildConnector, fetch as undiciFetch } from 'undici'

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SsrfBlockedError'
  }
}

function isPrivateIpv4Octets(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 127) return true                        // "this network" / loopback
  if (a === 10) return true                                     // private class A
  if (a === 172 && b >= 16 && b <= 31) return true              // private class B
  if (a === 192 && b === 168) return true                       // private class C
  if (a === 169 && b === 254) return true                       // link-local / cloud metadata
  if (a === 100 && b >= 64 && b <= 127) return true             // CGNAT 100.64.0.0/10
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true // IETF protocol assignments / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true          // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true           // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true            // TEST-NET-3
  if (a >= 224) return true                                     // multicast / reserved / broadcast
  return false
}

// Expands a valid IPv6 literal (compressed, zone-suffixed, or ending in a
// dotted quad) into its eight 16-bit groups, so every spelling of the same
// address is classified the same way. WHATWG URL parsing rewrites
// [::ffff:127.0.0.1] to [::ffff:7f00:1], and a string-prefix check on only
// one of those forms is exactly how an SSRF guard gets bypassed.
function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase()
  const zone = s.indexOf('%')
  if (zone !== -1) s = s.slice(0, zone)
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s)
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number)
    s = s.slice(0, dotted.index) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0) return null
  const groups = [...head, ...Array<string>(fill).fill('0'), ...tail].map(g => parseInt(g, 16))
  if (groups.length !== 8 || groups.some(g => Number.isNaN(g))) return null
  return groups
}

function isPrivateIpv6Groups(g: number[]): boolean {
  const embeddedV4 = (hi: number, lo: number) => isPrivateIpv4Octets(hi >> 8, hi & 0xff, lo >> 8)
  const zeroUpTo = (n: number) => g.slice(0, n).every(x => x === 0)

  // ::/96 — IPv4-compatible, and also covers :: (unspecified) and ::1 (loopback)
  if (zeroUpTo(6)) return embeddedV4(g[6], g[7])
  // ::ffff:0:0/96 — IPv4-mapped
  if (zeroUpTo(5) && g[5] === 0xffff) return embeddedV4(g[6], g[7])
  // ::ffff:0:0:0/96 — SIIT-translated
  if (zeroUpTo(4) && g[4] === 0xffff && g[5] === 0) return embeddedV4(g[6], g[7])
  // 64:ff9b::/96 — well-known NAT64 prefix
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every(x => x === 0)) return embeddedV4(g[6], g[7])
  // 64:ff9b:1::/48 — local-use NAT64, translates to whatever the operator chose
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true
  // 2002::/16 — 6to4, IPv4 in groups 1–2
  if (g[0] === 0x2002) return embeddedV4(g[1], g[2])
  // 2001:0::/32 — Teredo (embedded address is obfuscated; block outright)
  if (g[0] === 0x2001 && g[1] === 0) return true
  // 2001:db8::/32 — documentation
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true
  // 100::/64 — discard-only
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true
  if ((g[0] & 0xffc0) === 0xfe80) return true                  // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true                  // fec0::/10 deprecated site-local
  if ((g[0] & 0xfe00) === 0xfc00) return true                  // fc00::/7 ULA
  if ((g[0] & 0xff00) === 0xff00) return true                  // ff00::/8 multicast
  return false
}

export function isPrivateIp(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, '')
  if (net.isIPv4(bare)) {
    const [a, b, c] = bare.split('.').map(Number)
    return isPrivateIpv4Octets(a, b, c)
  }
  if (net.isIPv6(bare)) {
    const groups = ipv6Groups(bare)
    // Unparseable despite passing net.isIPv6: fail closed.
    return groups === null ? true : isPrivateIpv6Groups(groups)
  }
  return false
}

export function isPrivateHost(hostname: string): boolean {
  if (!hostname) return true
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost')) return true
  if (net.isIP(h)) return isPrivateIp(h)
  return false
}

// Verifies all resolved addresses are public, throwing SsrfBlockedError
// otherwise. Best-effort pre-flight only — for TCP-connect-time
// enforcement closing the DNS-rebinding TOCTOU window, use `hardenedFetch`
// below.
export async function assertPublicHostname(hostname: string): Promise<void> {
  if (isPrivateHost(hostname)) throw new SsrfBlockedError(`Refusing private host: ${hostname}`)
  if (net.isIP(hostname)) return
  let addrs: LookupAddress[]
  try {
    addrs = await dns.lookup(hostname, { all: true })
  } catch (err) {
    throw new SsrfBlockedError(`DNS lookup failed for ${hostname}: ${(err as Error).message}`)
  }
  for (const a of addrs) {
    if (isPrivateIp(a.address)) throw new SsrfBlockedError(`Refusing host resolving to private IP: ${hostname} → ${a.address}`)
  }
}

// undici Agent lookup hook: filters private IPs at TCP connect time,
// closing the DNS-rebinding gap a pre-flight assertPublicHostname leaves.
// Must honour `opts.all` — undici expects an array back when true;
// replying with the single-address shape crashes it. Exported for direct
// unit tests of both branches.
export function hardenedLookup(
  hostname: string,
  opts: dnsCb.LookupOptions,
  cb: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
): void {
  const reject = (addr?: string) => new SsrfBlockedError(
    `Refusing private IP after DNS resolution: ${hostname}${addr ? ` → ${addr}` : ''}`
  )
  if (opts.all) {
    dnsCb.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return (cb as (e: NodeJS.ErrnoException) => void)(err)
      const arr = addresses as dnsCb.LookupAddress[]
      const safe = arr.filter(a => !isPrivateIp(a.address))
      if (safe.length === 0) return (cb as unknown as (e: Error) => void)(reject(arr[0]?.address))
      ;(cb as unknown as (e: null, addrs: dnsCb.LookupAddress[]) => void)(null, safe)
    })
  } else {
    dnsCb.lookup(hostname, { ...opts, all: false }, (err, address, family) => {
      if (err) return (cb as (e: NodeJS.ErrnoException) => void)(err)
      if (isPrivateIp(address)) return (cb as (e: Error) => void)(reject(address))
      ;(cb as (e: null, a: string, f: number) => void)(null, address, family)
    })
  }
}

// Node skips `lookup` for IP-literal hosts, so check those here too. Every
// redirect hop connects through this, so a 302 to 169.254.169.254 is refused.
const lookupConnector = buildConnector({ lookup: hardenedLookup })
export const hardenedConnector: buildConnector.connector = (opts, cb) => {
  if (isPrivateHost(opts.hostname)) {
    cb(new SsrfBlockedError(`Refusing private host: ${opts.hostname}`), null)
    return
  }
  lookupConnector(opts, cb)
}

// Shared undici dispatcher applying the checks above to every connection.
// Uses undici's fetch + Agent rather than Node's global fetch: Node's
// bundled undici might not recognise our Agent as a compatible
// dispatcher, silently falling back to no rebinding protection.
export const hardenedAgent = new Agent({ connect: hardenedConnector })

// Drop-in fetch replacement routing through `hardenedAgent`. Use for any
// call whose hostname comes from user input or untrusted storage.
export const hardenedFetch: typeof undiciFetch = (input, init) =>
  undiciFetch(input, { ...init, dispatcher: hardenedAgent })

// Undici wraps connector errors in a generic TypeError whose `.cause` is
// the real error — walk the chain so a lookup-raised SsrfBlockedError is
// recognised.
export function findSsrfInChain(err: unknown): SsrfBlockedError | null {
  let cur: unknown = err
  while (cur instanceof Error) {
    if (cur instanceof SsrfBlockedError) return cur
    cur = cur.cause
  }
  return null
}

// When set, these base URLs are exempt from HTTPS/SSRF checks so tests can
// point at one or more local mock servers (comma-separated, e.g. for
// multi-tenant testing against two fake instances at once). Never set in prod.
export const ALLOW_TEST_INSTANCES: string[] = (process.env.ALLOW_TEST_INSTANCE ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
if (ALLOW_TEST_INSTANCES.length > 0 && process.env.NODE_ENV === 'production') {
  throw new Error('ALLOW_TEST_INSTANCE must not be set in production — it disables all SSRF protections')
}

// Drop-in for hardenedFetch: plain fetch for a designated test instance URL
// (bypasses the private-IP block), hardenedFetch otherwise. Centralised so
// auth, scanner, and proxy share one bypass definition.
export function instanceFetch(input: string, init?: Parameters<typeof hardenedFetch>[1]): ReturnType<typeof hardenedFetch> {
  if (ALLOW_TEST_INSTANCES.some((base) => input === base || input.startsWith(`${base}/`))) {
    return fetch(input, init as RequestInit) as unknown as ReturnType<typeof hardenedFetch>
  }
  return hardenedFetch(input, init)
}

// Pre-validates HTTPS + public IP, AND uses the hardened dispatcher to
// re-check at connect time.
export async function fetchPublicResource(url: string, init: Parameters<typeof undiciFetch>[1] = {}): ReturnType<typeof undiciFetch> {
  let parsed: URL
  try { parsed = new URL(url) } catch { throw new SsrfBlockedError(`Invalid URL: ${url}`) }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SsrfBlockedError(`Refusing non-http(s) URL: ${url}`)
  }
  await assertPublicHostname(parsed.hostname)
  return hardenedFetch(url, init)
}
