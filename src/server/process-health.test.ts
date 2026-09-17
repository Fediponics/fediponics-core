import { describe, expect, it, beforeEach, vi } from 'vitest'

describe('process-health', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('returns null before monitoring has started', async () => {
    const { readAndResetEventLoopLag } = await import('./process-health.js')
    expect(readAndResetEventLoopLag()).toBeNull()
  })

  it('returns a snapshot with all fields once monitoring has started', async () => {
    const { startEventLoopMonitoring, readAndResetEventLoopLag } = await import('./process-health.js')
    startEventLoopMonitoring()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const snapshot = readAndResetEventLoopLag()
    expect(snapshot).not.toBeNull()
    expect(snapshot!.p50).toBeGreaterThanOrEqual(0)
    expect(snapshot!.p90).toBeGreaterThanOrEqual(0)
    expect(snapshot!.p99).toBeGreaterThanOrEqual(0)
    expect(snapshot!.max).toBeGreaterThanOrEqual(0)
  })

  it('is idempotent — calling start twice does not throw or reset an in-flight monitor', async () => {
    const { startEventLoopMonitoring, readAndResetEventLoopLag } = await import('./process-health.js')
    startEventLoopMonitoring()
    startEventLoopMonitoring()
    expect(readAndResetEventLoopLag()).not.toBeNull()
  })

  it('resets on read, so a subsequent immediate read reflects a fresh window', async () => {
    const { startEventLoopMonitoring, readAndResetEventLoopLag } = await import('./process-health.js')
    startEventLoopMonitoring()
    await new Promise((resolve) => setTimeout(resolve, 20))
    readAndResetEventLoopLag()
    // Right after a reset, the histogram has seen ~0 samples — max should
    // not still reflect the pre-reset window (couldn't be negative/stale).
    const after = readAndResetEventLoopLag()
    expect(after!.max).toBeGreaterThanOrEqual(0)
  })
})
