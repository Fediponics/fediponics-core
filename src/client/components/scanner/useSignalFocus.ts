import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { SIGNAL_FOCUS_PARAM, signalFilterText } from './scoring-signal-defs.ts'

// "Filter checks" query, shared by every section that holds checks. A
// stats-page signal link (?signal=<key>) pre-fills it; once the matching
// row has rendered (some sections load async) we scroll to it.
export function useSignalFocus(ready: boolean): [string, Dispatch<SetStateAction<string>>] {
  const [focusSignal] = useState(() => new URLSearchParams(window.location.search).get(SIGNAL_FOCUS_PARAM))
  const focusFilter = focusSignal ? signalFilterText(focusSignal) : null
  const [filterText, setFilterText] = useState(focusFilter ?? '')
  useEffect(() => {
    if (!ready || !focusFilter) return
    let tries = 0
    const tryScroll = (last: boolean) => {
      // Rows tagged with their signal key win: two checks can share a label.
      const marks = [...document.querySelectorAll('mark')]
      const el = [...document.querySelectorAll('[data-signal-key]')].find((e) => e.getAttribute('data-signal-key') === focusSignal)
        ?? marks.find((m) => m.parentElement?.textContent === focusFilter)
        ?? (last ? marks[0] : undefined)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return !!el
    }
    if (tryScroll(false)) return
    const t = setInterval(() => {
      tries++
      if (tryScroll(tries >= 20) || tries >= 20) clearInterval(t)
    }, 150)
    return () => clearInterval(t)
  }, [ready, focusFilter, focusSignal])
  return [filterText, setFilterText]
}
