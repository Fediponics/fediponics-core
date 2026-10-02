import { useState, useEffect, FormEvent } from 'react'
import FediponicsWordmark from 'saas_else_core/components/FediponicsWordmark'
import { startOauth, unsupportedPlatformMessage } from '../lib/startOauth.ts'

export interface LoginProps {
  onLogin: () => void
  forceSignIn?: boolean
}

export default function Login({ onLogin: _onLogin, forceSignIn }: LoginProps) {
  const [instance, setInstance] = useState('')
  // Single-instance lock (OSS deployments): the server always locks sign-in
  // to INSTANCE_DOMAIN (or, if unset, refuses it) — there is no free-instance
  // entry or invite-only signup mode in core, so this page only ever shows
  // the locked host or a misconfiguration notice.
  const [instanceDomain, setInstanceDomain] = useState<string | null>(null)
  const [signupClosed, setSignupClosed] = useState(false)
  const [loading, setLoading] = useState(false)
  const params = new URLSearchParams(window.location.search)
  const [error, setError] = useState(
    params.get('error') === 'unsupported_platform'
      ? unsupportedPlatformMessage(params.get('software'))
      : params.get('error') === 'not_staff'
      ? 'Access denied. You must be a staff member on your Mastodon instance to sign in.'
      : params.get('error') === 'insufficient_permissions'
      ? 'Access denied. Your account was not granted admin:read permissions by your instance.'
      : params.get('error') === 'blocked'
      ? 'Your account has been blocked from accessing this app.'
      : params.get('error') === 'signup_closed'
      ? 'New signups are currently closed.'
      : params.get('error') === 'elevation_account_mismatch'
      ? 'Write access was not granted: you approved as a different Mastodon account than the one you started with. Try again with the same account.'
      : ''
  )

  useEffect(() => {
    ;(async () => {
      try {
        const res = await fetch('/auth/signup-mode')
        if (res.ok) {
          const data = await res.json() as { mode: string; instance_domain?: string | null; instance_login_target?: string | null }
          // The lock applies regardless of forceSignIn — a single-instance deploy
          // must pin the host on every login surface, including /signin.
          setInstanceDomain(data.instance_domain ?? null)
          // instance_login_target is usually identical to instance_domain — it
          // only differs when INSTANCE_DOMAIN has an explicit port (a local e2e
          // mock Mastodon server; never true for a real deployment).
          if (data.instance_domain) setInstance(data.instance_login_target ?? data.instance_domain)
          if (!forceSignIn && data.mode === 'closed') setSignupClosed(true)
        }
      } catch { /* ignore */ }
    })()
  }, [forceSignIn])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')

    const cleaned = instance.trim().replace(/^https?:\/\//, '').replace(/\/$/, '')
    if (!cleaned) {
      setError('Please enter your Mastodon instance URL')
      return
    }

    setLoading(true)
    const failure = await startOauth('/auth/login', { instance: cleaned })
    if (failure) {
      setError(failure)
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen relative flex items-center justify-center p-4" style={{ backgroundColor: '#d1fae5' }}>
      <div className="bg-white rounded-2xl shadow-lg p-8 w-full max-w-md relative">
        <div className="text-center mb-8">
          <h1><FediponicsWordmark className="h-20 mb-3" /></h1>
          <p className="text-gray-500 mt-1 text-sm">
            Sign in with your Mastodon instance to manage it
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {instanceDomain ? (
            <div>
              <p className="block text-sm font-medium text-gray-700 mb-1">Instance</p>
              <div className="w-full px-4 py-2.5 border border-gray-200 bg-gray-50 rounded-lg text-sm text-gray-900 font-medium">
                {instanceDomain}
              </div>
            </div>
          ) : (
            <div className="bg-yellow-50 text-yellow-800 text-sm px-4 py-3 rounded-lg">
              This app isn’t configured yet. The operator must set the <code className="font-mono">INSTANCE_DOMAIN</code> environment variable before anyone can sign in.
            </div>
          )}

          {signupClosed && (
            <div className="bg-yellow-50 text-yellow-800 text-sm px-4 py-2 rounded-lg">
              New signups are currently closed. Existing users can still sign in.
            </div>
          )}

          {error && (
            <div className="bg-red-50 text-red-700 text-sm px-4 py-2 rounded-lg">{error}</div>
          )}

          <button
            type="submit"
            disabled={loading || !instanceDomain}
            className="w-full bg-indigo-600 text-white py-2.5 rounded-lg font-medium hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {loading ? 'Redirecting...' : 'Sign in with Mastodon'}
          </button>
        </form>

        <p className="text-xs text-center text-gray-400 mt-6">
          Your credentials are stored locally in SQLite and never sent anywhere except your
          Mastodon instance.
        </p>
      </div>
    </div>
  )
}
