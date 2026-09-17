import dns from 'dns/promises'
import dnsCb from 'dns'
import type { LookupAddress } from 'dns'
import net from 'net'
import { Agent, fetch as undiciFetch } from 'undici'

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SsrfBlockedError'
  }
}

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    if (a === 0 || a === 127) return true                      // 0.x / loopback
    if (a === 10) return true                                   // private class A
    if (a === 172 && b >= 16 && b <= 31) return true            // private class B
    if (a === 192 && b === 168) return true                     // private class C
    if (a === 169 && b === 254) return true                     // link-local / cloud metadata
    if (a === 100 && b >= 64 && b <= 127) return true           // CGNAT 100.64.0.0/10
    if (a >= 224) return true                                   // multicast / reserved
    return false
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase().replace(/^\[|\]$/g, '')
    if (lower === '::1' || lower === '::') return true          // loopback / unspecified
    if (lower.startsWith('fe80:') || lower.startsWith('fe80::')) return true // link-local
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true           // ULA fc00::/7
    if (lower.startsWith('ff')) return true                     // multicast
    // IPv4-mapped IPv6 ::ffff:x.x.x.x — check inner v4
    const v4mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
    if (v4mapped && isPrivateIp(v4mapped[1])) return true
    return false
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

// Shared undici dispatcher applying `hardenedLookup` to every connection.
// Uses undici's fetch + Agent rather than Node's global fetch: Node's
// bundled undici might not recognise our Agent as a compatible
// dispatcher, silently falling back to no rebinding protection.
export const hardenedAgent = new Agent({
  connect: { lookup: hardenedLookup },
})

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
