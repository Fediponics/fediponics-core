import { useCallback, useEffect, useRef, useState } from 'react'
import { AuthStatus } from '../auth-types.ts'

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

  return { auth, checkAuth }
}
