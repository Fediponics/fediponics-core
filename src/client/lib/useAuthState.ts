import { useCallback, useEffect, useRef, useState } from 'react'
import { AuthStatus } from '../auth-types.ts'

// Dispatched on window by anything that changes what /auth/status reports
// (e.g. an entitlement change), so the rest of the app
// picks it up without a page reload.
export const AUTH_REFRESH_EVENT = 'auth-refresh'

export function useAuthState(onAuthChange?: (data: AuthStatus) => void) {
  const [auth, setAuth] = useState<AuthStatus | null>(null)

  // Keep the latest callback in a ref so checkAuth has a stable identity yet
  // always calls the current onAuthChange, even if the caller passes a fresh
  // closure each render.
  const onAuthChangeRef = useRef(onAuthChange)
  useEffect(() => {
    onAuthChangeRef.current = onAuthChange
  }, [onAuthChange])

  const checkAuth = useCallback(async () => {
    const res = await fetch('/auth/status')
    const data: AuthStatus = await res.json()
    setAuth(data)
    onAuthChangeRef.current?.(data)
  }, [])

  useEffect(() => {
    checkAuth()
  }, [checkAuth])

  // Refresh in the background on the event above, and whenever the tab is
  // shown again: a change can land while the user is elsewhere (a
  // server-side update, another tab). Failures are ignored —
  // the state already on screen is still the best one we have.
  useEffect(() => {
    const refresh = () => { checkAuth().catch(() => {}) }
    const onVisibility = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener(AUTH_REFRESH_EVENT, refresh)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener(AUTH_REFRESH_EVENT, refresh)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [checkAuth])

  return { auth, checkAuth }
}
