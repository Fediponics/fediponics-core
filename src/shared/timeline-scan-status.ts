// Why timeline scan can't run for an instance (see timelineScanBlockers in server/timeline-scan/runnable.ts).
export type TimelineScanBlocker = 'off' | 'no_access' | 'plan' | 'no_account' | 'token_gone' | 'not_signed_in'

// What an instance's stream is doing, as the operator's views show it (see streamHealth in server/timeline-scan/runnable.ts).
// no_stream: the worker is checking in for others but opened none for it, so its account's token likely won't decrypt.
export type StreamHealth = 'not_running' | 'stale' | 'no_stream' | 'error' | 'reconnecting' | 'connected' | 'starting'

// Running, or on its way: a supervisor holds the stream or is about to.
export const isStreamRunning = (health: StreamHealth): boolean =>
  health === 'connected' || health === 'reconnecting' || health === 'starting'
