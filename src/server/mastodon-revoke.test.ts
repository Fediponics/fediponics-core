import { afterEach, describe, expect, it, vi } from 'vitest'

const instanceFetchSpy = vi.fn<(url: string, init: { body: string }) => Promise<Response>>()
vi.mock('./ssrf.js', () => ({ instanceFetch: (url: string, init: { body: string }) => instanceFetchSpy(url, init) }))

const { revokeMastodonToken } = await import('./mastodon-revoke.js')

const instance = {
  instance_url: 'https://masto.example', client_id: 'cid-new', client_secret: 'secret-new',
  prev_client_id: 'cid-old', prev_client_secret: 'secret-old',
}
const answer = (...statuses: number[]) => {
  for (const status of statuses) instanceFetchSpy.mockResolvedValueOnce(new Response('{}', { status }))
}
// The form fields of each revoke request sent.
const sent = () => instanceFetchSpy.mock.calls.map(([url, init]): Record<string, string> =>
  ({ url, ...Object.fromEntries(new URLSearchParams(init.body)) }))

describe('revokeMastodonToken', () => {
  afterEach(() => { instanceFetchSpy.mockReset(); vi.restoreAllMocks() })

  it('revokes with the current app, form-encoded', async () => {
    answer(200)
    expect(await revokeMastodonToken(instance, 'tok')).toBe(true)
    expect(sent()).toEqual([{ url: 'https://masto.example/oauth/revoke', client_id: 'cid-new', client_secret: 'secret-new', token: 'tok' }])
  })

  it('retries as the previous app when the token belongs to it', async () => {
    answer(403, 200)
    expect(await revokeMastodonToken(instance, 'tok')).toBe(true)
    expect(sent().map((s) => s.client_id)).toEqual(['cid-new', 'cid-old'])
  })

  it('reports failure, without throwing, when Mastodon refuses or errors', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    answer(500)
    expect(await revokeMastodonToken(instance, 'tok')).toBe(false)
    answer(403)
    expect(await revokeMastodonToken({ ...instance, prev_client_id: null, prev_client_secret: null }, 'tok')).toBe(false)
    answer(403, 401)
    expect(await revokeMastodonToken(instance, 'tok')).toBe(false)
    instanceFetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    expect(await revokeMastodonToken(instance, 'tok')).toBe(false)
    expect(warn).toHaveBeenCalledTimes(4)
  })

  it('sends nothing when the instance has no app credentials', async () => {
    expect(await revokeMastodonToken({ ...instance, client_id: null, client_secret: null }, 'tok')).toBe(false)
    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })
})
