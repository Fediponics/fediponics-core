import { useEffect, useState } from 'react'
import { signInErrorMessage } from '../lib/signInErrors.ts'

// Shows a sign-in or write-access failure to a user who is still signed in:
// ?auth_error= on any page, or ?error= on /signin, which redirects them away.
export default function AuthErrorBanner() {
  const [message, setMessage] = useState(() => {
    const params = new URLSearchParams(window.location.search)
    const code = params.get('auth_error') ?? (window.location.pathname === '/signin' ? params.get('error') : null)
    return signInErrorMessage(code, params.get('software'))
  })

  useEffect(() => {
    const url = new URL(window.location.href)
    if (!url.searchParams.has('auth_error')) return
    url.searchParams.delete('auth_error')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  }, [])

  if (!message) return null
  return (
    <div role="alert" className="fixed top-4 left-4 right-4 z-50 mx-auto max-w-xl flex items-start gap-3 rounded-lg bg-red-50 text-red-800 ring-1 ring-red-200 text-sm px-4 py-3 shadow-lg">
      <span className="flex-1">{message}</span>
      <button onClick={() => setMessage('')} aria-label="Dismiss" className="text-red-400 hover:text-red-700">✕</button>
    </div>
  )
}
