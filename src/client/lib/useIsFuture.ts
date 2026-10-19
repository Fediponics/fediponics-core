import { useCallback, useSyncExternalStore } from 'react'

// setTimeout fires at once for delays over 2^31-1 ms (~24.8 days).
const MAX_TIMEOUT_MS = 2 ** 31 - 1

// Whether untilMs is still ahead, re-rendering once when it passes. Null or
// NaN counts as not ahead. Long waits re-arm in chunks under the timer cap.
export function useIsFuture(untilMs: number | null): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    if (untilMs === null || Number.isNaN(untilMs)) return () => {}
    let t: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      const ms = untilMs - Date.now()
      if (ms <= 0) { onChange(); return }
      t = setTimeout(arm, Math.min(ms, MAX_TIMEOUT_MS))
    }
    arm()
    return () => clearTimeout(t)
  }, [untilMs])
  return useSyncExternalStore(subscribe, () => untilMs !== null && untilMs > Date.now())
}
