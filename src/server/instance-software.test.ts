import { beforeEach, describe, expect, it, vi } from 'vitest'

const instanceFetchSpy = vi.fn()
vi.mock('./ssrf.js', () => ({ instanceFetch: instanceFetchSpy }))

const { detectInstanceSoftware } = await import('./instance-software.js')

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const wellKnown = (href: string) => json({ links: [{ rel: 'http://nodeinfo.diaspora.software/ns/schema/2.1', href }] })

beforeEach(() => instanceFetchSpy.mockReset())

describe('detectInstanceSoftware', () => {
  it('returns the lowercased software name from the nodeinfo document', async () => {
    instanceFetchSpy
      .mockResolvedValueOnce(wellKnown('https://mk.example/nodeinfo/2.1'))
      .mockResolvedValueOnce(json({ software: { name: 'Misskey', version: '2026.10.0' } }))

    expect(await detectInstanceSoftware('https://mk.example')).toBe('misskey')
    expect(instanceFetchSpy.mock.calls.map(c => c[0])).toEqual([
      'https://mk.example/.well-known/nodeinfo',
      'https://mk.example/nodeinfo/2.1',
    ])
  })

  it('ignores a nodeinfo link pointing at another origin', async () => {
    instanceFetchSpy.mockResolvedValueOnce(wellKnown('https://elsewhere.example/nodeinfo/2.1'))
    expect(await detectInstanceSoftware('https://mk.example')).toBeNull()
    expect(instanceFetchSpy).toHaveBeenCalledTimes(1)
  })

  it('returns null when nodeinfo is missing', async () => {
    instanceFetchSpy.mockResolvedValueOnce(new Response('nope', { status: 404 }))
    expect(await detectInstanceSoftware('https://mk.example')).toBeNull()
  })

  it('returns null when the fetch throws', async () => {
    instanceFetchSpy.mockRejectedValueOnce(new Error('timeout'))
    expect(await detectInstanceSoftware('https://mk.example')).toBeNull()
  })

  it('rejects a software name with unexpected characters', async () => {
    instanceFetchSpy
      .mockResolvedValueOnce(wellKnown('/nodeinfo/2.0'))
      .mockResolvedValueOnce(json({ software: { name: '<script>' } }))
    expect(await detectInstanceSoftware('https://mk.example')).toBeNull()
  })
})
