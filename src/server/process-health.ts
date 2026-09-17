import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks'

let histogram: IntervalHistogram | null = null

// Starts a continuous, process-wide event-loop-lag monitor. Call once at
// real server boot (startServer in create-app.ts) — not from createCoreApp,
// which every test file also builds an app through.
export function startEventLoopMonitoring(): void {
  if (histogram) return
  histogram = monitorEventLoopDelay({ resolution: 20 })
  histogram.enable()
}

export interface EventLoopLagSnapshot {
  p50: number
  p90: number
  p99: number
  max: number
}

// Reads current percentiles (ms) and resets the histogram, so each read
// reflects "since the last time someone looked" rather than an
// ever-diluting cumulative average since process start — appropriate for a
// dashboard a single operator polls periodically, not a metrics pipeline
// aggregating from multiple readers.
export function readAndResetEventLoopLag(): EventLoopLagSnapshot | null {
  if (!histogram) return null
  const snapshot: EventLoopLagSnapshot = {
    p50: histogram.percentile(50) / 1e6,
    p90: histogram.percentile(90) / 1e6,
    p99: histogram.percentile(99) / 1e6,
    max: histogram.max / 1e6,
  }
  histogram.reset()
  return snapshot
}
