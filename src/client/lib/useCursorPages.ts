import { useCallback, useState } from 'react'

// Mastodon max_id paging state. `history` holds the max_id used to reach each
// page (empty on the first page). The page fetch reports the following page's
// cursor through setNextMaxId; next/prev/first move and return the cursor to load.
export function useCursorPages() {
  const [history, setHistory] = useState<string[]>([])
  const [nextMaxId, setNextMaxId] = useState<string | null>(null)
  const reset = useCallback(() => setHistory([]), [])

  return {
    page: history.length,
    // The cursor for reloading the page being shown.
    current: history[history.length - 1] as string | undefined,
    nextMaxId,
    setNextMaxId,
    reset,
    next: (): string | undefined => {
      if (!nextMaxId) return undefined
      setHistory([...history, nextMaxId])
      return nextMaxId
    },
    prev: (): string | undefined => {
      const previous = history.slice(0, -1)
      setHistory(previous)
      return previous[previous.length - 1]
    },
    first: (): undefined => {
      setHistory([])
      return undefined
    },
  }
}

export type CursorPages = ReturnType<typeof useCursorPages>
