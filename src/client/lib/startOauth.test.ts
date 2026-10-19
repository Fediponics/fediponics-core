// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { startOauth, unsupportedPlatformMessage } from './startOauth.ts'

afterEach(() => vi.unstubAllGlobals())

function stub(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchMock)
  const location = { href: '' }
  vi.stubGlobal('location', location)
  return { fetchMock, location }
}

describe('startOauth', () => {
  it('POSTs with the CSRF header and navigates to the returned authorize URL', async () => {
    const { fetchMock, location } = stub(200, { url: 'https://m.social/oauth/authorize?state=abc' })

    expect(await startOauth('/auth/login', { instance: 'm.social', invite: 'tok' })).toBeNull()

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/auth/login')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('X-Requested-With')).toBe('XMLHttpRequest')
    expect(JSON.parse(init.body as string)).toEqual({ instance: 'm.social', invite: 'tok' })
    expect(location.href).toBe('https://m.social/oauth/authorize?state=abc')
  })

  it('translates known server error codes and stays on the page', async () => {
    const { location } = stub(400, { error: 'instance_not_allowed' })
    expect(await startOauth('/auth/login', { instance: 'x' })).toMatch(/configured Mastodon instance/)
    expect(location.href).toBe('')
  })

  it('names the unsupported server software', async () => {
    stub(400, { error: 'unsupported_platform', software: 'misskey' })
    expect(await startOauth('/auth/login', { instance: 'x' })).toBe("Misskey isn't supported yet. Fediponics currently works with Mastodon servers only.")
  })

  it('capitalizes unknown software names for unsupported servers', async () => {
    stub(400, { error: 'unsupported_platform', software: 'mitra' })
    expect(await startOauth('/auth/login', { instance: 'x' })).toMatch(/^Mitra isn't supported yet/)
  })

  it('treats a name that collides with an Object.prototype key as unknown software', async () => {
    stub(400, { error: 'unsupported_platform', software: 'constructor' })
    expect(await startOauth('/auth/login', { instance: 'x' })).toMatch(/^Constructor isn't supported yet/)
  })

  it('passes through a readable server error', async () => {
    stub(400, { error: 'Invalid instance URL' })
    expect(await startOauth('/auth/link', { instance: 'x' })).toBe('Invalid instance URL')
  })

  it('falls back to a generic message when the request fails outright', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    vi.stubGlobal('location', { href: '' })
    expect(await startOauth('/auth/login', { instance: 'x' })).toMatch(/Could not start sign-in/)
  })
})

describe('unsupportedPlatformMessage', () => {
  it('falls back to a generic name for a missing or malformed software param', () => {
    expect(unsupportedPlatformMessage(null)).toMatch(/^This server isn't supported yet/)
    expect(unsupportedPlatformMessage('Evil Corp: click here')).toMatch(/^This server isn't supported yet/)
  })
})
