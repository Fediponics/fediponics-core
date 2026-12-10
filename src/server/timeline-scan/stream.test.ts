import { beforeEach, describe, expect, it, vi } from 'vitest'

const instanceFetchSpy = vi.fn()
vi.mock('../ssrf.js', () => ({ instanceFetch: instanceFetchSpy, ALLOW_TEST_INSTANCES: ['http://localhost:3000'] }))

const { readSse, streamingBaseUrl, openPublicStream, StreamHttpError } = await import('./stream.js')

beforeEach(() => instanceFetchSpy.mockReset())

const instanceInfo = (streaming: unknown) => new Response(JSON.stringify({ configuration: { urls: { streaming } } }))

describe('streamingBaseUrl', () => {
  it('uses the streaming host the instance names, as https', async () => {
    instanceFetchSpy.mockResolvedValue(instanceInfo('wss://streaming.home.example'))
    expect(await streamingBaseUrl('https://home.example')).toBe('https://streaming.home.example')
    expect(instanceFetchSpy).toHaveBeenCalledWith('https://home.example/api/v2/instance', expect.anything())
  })

  it('falls back to the instance itself for a plain-http host, a missing one, or a failed request', async () => {
    instanceFetchSpy.mockResolvedValueOnce(instanceInfo('ws://streaming.home.example'))
    expect(await streamingBaseUrl('https://home.example')).toBe('https://home.example')
    instanceFetchSpy.mockResolvedValueOnce(instanceInfo(undefined))
    expect(await streamingBaseUrl('https://home.example')).toBe('https://home.example')
    instanceFetchSpy.mockResolvedValueOnce(new Response('nope', { status: 500 }))
    expect(await streamingBaseUrl('https://home.example')).toBe('https://home.example')
    instanceFetchSpy.mockRejectedValueOnce(new Error('ENOTFOUND'))
    expect(await streamingBaseUrl('https://home.example')).toBe('https://home.example')
  })

  it('allows a plain-http streaming host only for an allowed test instance', async () => {
    instanceFetchSpy.mockResolvedValue(instanceInfo('ws://localhost:3000'))
    expect(await streamingBaseUrl('http://localhost:3000')).toBe('http://localhost:3000')
  })
})

describe('openPublicStream', () => {
  it('opens the stream for the scope with the token', async () => {
    const body = new ReadableStream()
    instanceFetchSpy.mockResolvedValue(new Response(body))
    const signal = new AbortController().signal
    expect(await openPublicStream('https://s.example', 'tok', 'remote', signal)).toBe(body)
    expect(instanceFetchSpy).toHaveBeenCalledWith('https://s.example/api/v1/streaming/public/remote', {
      headers: { Authorization: 'Bearer tok', Accept: 'text/event-stream' }, signal,
    })
    await openPublicStream('https://s.example', 'tok', 'local', signal)
    await openPublicStream('https://s.example', 'tok', 'all', signal)
    expect(instanceFetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://s.example/api/v1/streaming/public/remote', 'https://s.example/api/v1/streaming/public/local', 'https://s.example/api/v1/streaming/public',
    ])
  })

  it('throws the HTTP status when the server refuses', async () => {
    instanceFetchSpy.mockResolvedValue(new Response('denied', { status: 401 }))
    const err = await openPublicStream('https://s.example', 'tok', 'all', new AbortController().signal).catch((e) => e)
    expect(err).toBeInstanceOf(StreamHttpError)
    expect(err.status).toBe(401)
  })
})

async function* chunks(...parts: string[]) {
  for (const p of parts) yield new TextEncoder().encode(p)
}

async function collect(body: AsyncIterable<Uint8Array>, onActivity?: () => void) {
  const out = []
  for await (const ev of readSse(body, onActivity)) out.push(ev)
  return out
}

describe('readSse', () => {
  it('reassembles events split across chunks and skips heartbeats', async () => {
    const activity = vi.fn()
    const events = await collect(chunks('event: upd', 'ate\ndata: {"id":', '"1"}\r\n\r\n:thump\n\n', 'event: delete\ndata: 99\n\n'), activity)
    expect(events).toEqual([{ event: 'update', data: '{"id":"1"}' }, { event: 'delete', data: '99' }])
    expect(activity).toHaveBeenCalledTimes(4)
  })

  it('joins multi-line data and ignores an unfinished trailing event', async () => {
    const events = await collect(chunks('data: a\ndata: b\n\nevent: update\ndata: partial'))
    expect(events).toEqual([{ event: 'message', data: 'a\nb' }])
  })
})
