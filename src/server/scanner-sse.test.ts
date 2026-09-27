import { afterEach, describe, it, expect, vi } from 'vitest'
import type { Response } from 'express'
import { registerSseClient, broadcastConfig, broadcastAll, startSseHeartbeat } from './scanner-sse.js'

function fakeRes(): Response & { write: ReturnType<typeof vi.fn> } {
  return { write: vi.fn() } as unknown as Response & { write: ReturnType<typeof vi.fn> }
}

// Must run before any client is registered anywhere else in this file — the
// client map is module-level state with no reset hook, so registrations from
// later tests would otherwise make this a false negative.
describe('broadcastAll — before any client registers', () => {
  it('is a no-op when there are no clients at all', () => {
    expect(() => broadcastAll({ x: 1 })).not.toThrow()
  })
})

describe('registerSseClient / broadcastConfig', () => {
  it('writes an SSE-formatted payload to a registered client for that instance', () => {
    const res = fakeRes()
    registerSseClient('1', res, 'tok-1')
    broadcastConfig('1', { foo: 'bar' })
    expect(res.write).toHaveBeenCalledWith('data: {"foo":"bar"}\n\n')
  })

  it('does not write to clients registered under a different instance', () => {
    const res = fakeRes()
    registerSseClient('2', res, 'tok-2')
    broadcastConfig('999', { foo: 'bar' })
    expect(res.write).not.toHaveBeenCalled()
  })

  it('is a no-op when there are no clients for that instance', () => {
    expect(() => broadcastConfig('9999', { foo: 'bar' })).not.toThrow()
  })

  it('broadcasts to multiple clients on the same instance', () => {
    const a = fakeRes()
    const b = fakeRes()
    registerSseClient('3', a, 'tok-a')
    registerSseClient('3', b, 'tok-b')
    broadcastConfig('3', { x: 1 })
    expect(a.write).toHaveBeenCalledTimes(1)
    expect(b.write).toHaveBeenCalledTimes(1)
  })

  it('stops writing to a client after it unregisters', () => {
    const res = fakeRes()
    const unregister = registerSseClient('4', res, 'tok-4')
    unregister()
    broadcastConfig('4', { x: 1 })
    expect(res.write).not.toHaveBeenCalled()
  })

  it('swallows a write error from an already-disconnected client', () => {
    const res = fakeRes()
    res.write.mockImplementation(() => { throw new Error('client gone') })
    registerSseClient('5', res, 'tok-5')
    expect(() => broadcastConfig('5', { x: 1 })).not.toThrow()
  })

  it('unregistering one client does not affect another on the same instance', () => {
    const a = fakeRes()
    const b = fakeRes()
    const unregisterA = registerSseClient('6', a, 'tok-a')
    registerSseClient('6', b, 'tok-b')
    unregisterA()
    broadcastConfig('6', { x: 1 })
    expect(a.write).not.toHaveBeenCalled()
    expect(b.write).toHaveBeenCalledTimes(1)
  })

  // Each connected tab keeps its own session's token id, so one save by
  // one admin can correctly inform every other open tab on the same
  // instance — not just repeat back whichever token made the change.
  it('enrichForClient computes a different value per client from their own token id', () => {
    const a = fakeRes()
    const b = fakeRes()
    registerSseClient('7', a, 'tok-a')
    registerSseClient('7', b, 'tok-b')
    broadcastConfig('7', { base: true }, (tokenId) => ({ owner: tokenId }))
    expect(a.write).toHaveBeenCalledWith('data: {"base":true,"owner":"tok-a"}\n\n')
    expect(b.write).toHaveBeenCalledWith('data: {"base":true,"owner":"tok-b"}\n\n')
  })

  // A throwing enrichForClient (e.g. a DB error) must not take down the
  // whole broadcast: every client should still get the base payload.
  it('falls back to the base payload for a client whose enrichForClient throws', () => {
    const res = fakeRes()
    registerSseClient('8', res, 'tok-8')
    expect(() => broadcastConfig('8', { base: true }, () => { throw new Error('boom') })).not.toThrow()
    expect(res.write).toHaveBeenCalledWith('data: {"base":true}\n\n')
  })

  it('still enriches later clients after an earlier one throws', () => {
    const bad = fakeRes()
    const good = fakeRes()
    registerSseClient('9', bad, 'tok-bad')
    registerSseClient('9', good, 'tok-good')
    broadcastConfig('9', { base: true }, (tokenId) => {
      if (tokenId === 'tok-bad') throw new Error('boom')
      return { owner: tokenId }
    })
    expect(bad.write).toHaveBeenCalledWith('data: {"base":true}\n\n')
    expect(good.write).toHaveBeenCalledWith('data: {"base":true,"owner":"tok-good"}\n\n')
  })
})

describe('broadcastAll — with clients registered', () => {
  it('writes to clients across every instance', () => {
    const a = fakeRes()
    const b = fakeRes()
    registerSseClient('10', a, 'tok-a')
    registerSseClient('20', b, 'tok-b')
    broadcastAll({ everyone: true })
    expect(a.write).toHaveBeenCalledWith('data: {"everyone":true}\n\n')
    expect(b.write).toHaveBeenCalledWith('data: {"everyone":true}\n\n')
  })
})

describe('startSseHeartbeat', () => {
  afterEach(() => { vi.useRealTimers() })

  function streamRes() {
    return { write: vi.fn(), end: vi.fn() } as unknown as Response & { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }
  }

  it('keeps the stream alive while the session is still allowed', async () => {
    vi.useFakeTimers()
    const res = streamRes()
    const stop = startSseHeartbeat(res, async () => true, 1000)
    await vi.advanceTimersByTimeAsync(3000)
    expect(res.write).toHaveBeenCalledTimes(3)
    expect(res.end).not.toHaveBeenCalled()
    stop()
  })

  it('ends the stream, and stops checking, once the session is gone', async () => {
    vi.useFakeTimers()
    const res = streamRes()
    let allowed = true
    const stillAllowed = vi.fn(async () => allowed)
    startSseHeartbeat(res, stillAllowed, 1000)
    await vi.advanceTimersByTimeAsync(1000)
    allowed = false
    await vi.advanceTimersByTimeAsync(1000)
    expect(res.end).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(stillAllowed).toHaveBeenCalledTimes(2)
    expect(res.write).toHaveBeenCalledTimes(1)
  })

  it('stops when the connection closes', async () => {
    vi.useFakeTimers()
    const res = streamRes()
    const stop = startSseHeartbeat(res, async () => true, 1000)
    stop()
    await vi.advanceTimersByTimeAsync(5000)
    expect(res.write).not.toHaveBeenCalled()
  })
})

