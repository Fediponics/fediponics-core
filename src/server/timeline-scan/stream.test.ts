import { describe, expect, it, vi } from 'vitest'
import { readSse } from './stream.js'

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
