import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from './api.ts'

// Loads an app-admin cache's stats; `reload` refetches after a save or purge.
// Only the first load reports `loading`, so a reload keeps the page (and any
// form state on it) mounted.
export function useCacheStats<T>(endpoint: string) {
  const [stats, setStats] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const reload = useCallback(async () => {
    setError('')
    try {
      const res = await apiFetch(endpoint)
      if (!res.ok) throw new Error('Failed to load cache stats')
      setStats(await res.json() as T)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error')
    } finally {
      setLoading(false)
    }
  }, [endpoint])

  useEffect(() => { void reload() }, [reload])

  return { stats, loading, error, reload }
}
