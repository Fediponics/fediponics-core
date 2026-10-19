import { useCallback, useSyncExternalStore } from 'react'
import { formatTimeRemaining } from './formatTimeRemaining.ts'

// A self-ticking "in 4m 12s", so only this text re-renders each second
// instead of the whole page around it. An invalid date reads "shortly".
export function TimeRemaining({ until }: { until: Date }) {
  const untilMs = until.getTime()
  const subscribe = useCallback((onChange: () => void) => {
    if (Number.isNaN(untilMs) || untilMs <= Date.now()) return () => {}
    const t = setInterval(() => {
      onChange()
      if (Date.now() >= untilMs) clearInterval(t)
    }, 1000)
    return () => clearInterval(t)
  }, [untilMs])
  // Whole seconds left: React re-renders only when the text would change.
  const secondsLeft = useSyncExternalStore(subscribe, () =>
    Number.isNaN(untilMs) ? 0 : Math.max(0, Math.floor((untilMs - Date.now()) / 1000)))
  return <>{formatTimeRemaining(new Date(secondsLeft * 1000), 0)}</>
}
