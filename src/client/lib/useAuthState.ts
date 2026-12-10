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
    const data = signedOutOnce(await res.json() as AuthStatus)
    setAuth(data)
    onAuthChangeRef.current?.(data)
  }, [])

  useEffect(() => {
    checkAuth()
  }, [checkAuth])

  // Refresh in the background on the event above, and whenever the tab is
  // shown or focused again: a change can land while the user is elsewhere (a
  // server-side update, another tab, another device).
  // Failures are ignored — the state on screen is still the best we have.
  // One check at a time: focus and visibilitychange fire together. The event
  // (sent on a 401) queues one more, as the running check may predate it.
  useEffect(() => {
    let running = false
    let again = false
    const refresh = (queue: boolean) => {
      if (running) { again ||= queue; return }
      running = true
      checkAuth().catch(() => {}).finally(() => {
        running = false
        if (again) { again = false; refresh(false) }
      })
    }
    const onEvent = () => refresh(true)
    const onFocus = () => refresh(false)
    const onVisibility = () => { if (document.visibilityState === 'visible') refresh(false) }
    window.addEventListener(AUTH_REFRESH_EVENT, onEvent)
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener(AUTH_REFRESH_EVENT, onEvent)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [checkAuth])

  return { auth, checkAuth }
}

// "You were signed out" shows once per tab, not on every check of a dead cookie.
const SIGNED_OUT_SHOWN = 'signedOutShown'
function signedOutOnce(data: AuthStatus): AuthStatus {
  try {
    if (data.authenticated) { sessionStorage.removeItem(SIGNED_OUT_SHOWN); return data }
    if (!data.signed_out) return data
    if (sessionStorage.getItem(SIGNED_OUT_SHOWN)) return { ...data, signed_out: false }
    sessionStorage.setItem(SIGNED_OUT_SHOWN, '1')
  } catch { /* storage unavailable: show it each time */ }
  return data
}
