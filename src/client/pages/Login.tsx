import { useState, useEffect, useRef, FormEvent } from 'react'
import { Link } from 'react-router-dom'

function useDebounce<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

interface LoginProps {
  onLogin: () => void
  forceSignIn?: boolean
}

type SignupMode = 'open' | 'closed' | 'invite_only'

export default function Login({ onLogin: _onLogin, forceSignIn }: LoginProps) {
  const [instance, setInstance] = useState('')
  const [inviteToken, setInviteToken] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '')
  const [showInviteField, setShowInviteField] = useState(() => !!new URLSearchParams(window.location.search).get('token'))
  const [signupMode, setSignupMode] = useState<SignupMode>('open')
  const [loading, setLoading] = useState(false)
  const [servers, setServers] = useState<string[]>([])
  const [serversLoading, setServersLoading] = useState(false)
  const [rateLimited, setRateLimited] = useState(false)
  const [showDropdown, setShowDropdown] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const dropdownRef = useRef<HTMLUListElement>(null)
  const params = new URLSearchParams(window.location.search)
  const [error, setError] = useState(
    params.get('error') === 'not_staff'
      ? 'Access denied. You must be a staff member on your Mastodon instance to sign in.'
      : params.get('error') === 'insufficient_permissions'
      ? 'Access denied. Your account was not granted admin:read permissions by your instance.'
      : params.get('error') === 'blocked'
      ? 'Your account has been blocked from accessing this app.'
      : params.get('error') === 'signup_closed'
      ? 'New signups are currently closed.'
      : params.get('error') === 'invite_required' || params.get('error') === 'invite_invalid'
      ? 'A valid invite token is required to sign in.'
      : params.get('error') === 'elevation_account_mismatch'
      ? 'Write access was not granted: you approved as a different Mastodon account than the one you started with. Try again with the same account.'
      : ''
  )

  // Waitlist state
  const [homeMode, setHomeMode] = useState<SignupMode | null>(null)
  const [view, setView] = useState<'waitlist' | 'login'>('login')
  const [waitlistEmail, setWaitlistEmail] = useState('')
  const [waitlistSubmitting, setWaitlistSubmitting] = useState(false)
  const [waitlistSuccess, setWaitlistSuccess] = useState(false)
  const [waitlistError, setWaitlistError] = useState('')

  // Check home signup mode on mount
  useEffect(() => {
    ;(async () => {
      try {
        const res = await fetch('/auth/signup-mode')
        if (res.ok) {
          const data = await res.json() as { mode: SignupMode }
          setHomeMode(data.mode)
          if (data.mode === 'open' || forceSignIn) setView('login')
          else setView('waitlist')
        }
      } catch { /* ignore */ }
    })()
  }, [forceSignIn])

  const debouncedInstance = useDebounce(instance, 400)

  useEffect(() => {
    const raw = debouncedInstance.trim().replace(/^https?:\/\//, '').replace(/\/$/, '')
    if (!raw) { setSignupMode(homeMode ?? 'open'); return }
    const controller = new AbortController()
    ;(async () => {
      try {
        const res = await fetch(`/auth/signup-mode?instance=${encodeURIComponent(raw)}`, { signal: controller.signal })
        if (res.status === 429) {
          const retryAfter = res.headers.get('Retry-After')
          const seconds = retryAfter ? parseInt(retryAfter, 10) : null
          const wait = seconds && !isNaN(seconds)
            ? seconds >= 60
              ? `${Math.ceil(seconds / 60)} minute${Math.ceil(seconds / 60) !== 1 ? 's' : ''}`
              : `${seconds} second${seconds !== 1 ? 's' : ''}`
            : null
          setError(`Too many requests. Please wait${wait ? ` ${wait}` : ' a moment'} before trying again.`)
          setRateLimited(true)
          return
        }
        if (res.ok) {
          const data = await res.json() as { mode: SignupMode }
          setSignupMode(data.mode)
        }
      } catch { /* ignore */ }
    })()
    return () => controller.abort()
  }, [debouncedInstance, homeMode])

  useEffect(() => {
    const query = debouncedInstance.trim().replace(/^https?:\/\//, '').replace(/\/$/, '')
    if (!query || rateLimited) { setServers([]); setServersLoading(false); setShowDropdown(false); return }
    setServersLoading(true)
    const controller = new AbortController()
    ;(async () => {
      try {
        const res = await fetch(
          `https://instances.social/api/1.0/instances/search?count=20&q=${encodeURIComponent(query)}`,
          { headers: { Authorization: `Bearer ${import.meta.env.VITE_INSTANCES_SOCIAL_TOKEN}` }, signal: controller.signal }
        )
        if (res.ok) {
          const data = await res.json() as { instances: { name: string }[] }
          const names = data.instances.map((s) => s.name)
          setServers(names)
          const exactMatch = names.length === 1 && names[0] === query
          setShowDropdown(names.length > 0 && !exactMatch)
          setHighlightedIndex(0)
        }
      } catch { /* ignore */ } finally {
        setServersLoading(false)
      }
    })()
    return () => controller.abort()
  }, [debouncedInstance, rateLimited])

  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (
        inputRef.current && !inputRef.current.contains(e.target as Node) &&
        dropdownRef.current && !dropdownRef.current.contains(e.target as Node)
      ) {
        setShowDropdown(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')

    const cleaned = instance.trim().replace(/^https?:\/\//, '').replace(/\/$/, '')
    if (!cleaned) {
      setError('Please enter your Mastodon instance URL')
      return
    }

    setLoading(true)
    let url = `/auth/login?instance=${encodeURIComponent(cleaned)}`
    if (signupMode === 'invite_only' && inviteToken.trim()) {
      url += `&invite=${encodeURIComponent(inviteToken.trim())}`
    }
    window.location.href = url
  }

  const handleWaitlistSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setWaitlistError('')
    const email = waitlistEmail.trim()
    if (!email || !email.includes('@')) {
      setWaitlistError('Please enter a valid email address.')
      return
    }
    setWaitlistSubmitting(true)
    try {
      const res = await fetch('/auth/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ email }),
      })
      if (res.ok) {
        setWaitlistSuccess(true)
      } else {
        const data = await res.json() as { error?: string }
        setWaitlistError(data.error ?? 'Something went wrong. Please try again.')
      }
    } catch {
      setWaitlistError('Something went wrong. Please try again.')
    }
    setWaitlistSubmitting(false)
  }

  const footer = (
    <p className="text-xs text-center mt-3 flex items-center justify-center gap-3">
      <Link to="/about" className="text-gray-400 hover:text-gray-600 transition-colors">About</Link>
      <Link to="/faq" className="text-gray-400 hover:text-gray-600 transition-colors">FAQ</Link>
    </p>
  )

  if (view === 'waitlist') {
    return (
      <div className="min-h-screen relative flex items-center justify-center p-4" style={{ backgroundColor: '#d1fae5' }}>
        <div className="absolute inset-0" style={{ backgroundImage: "url('/plant-background.png')", backgroundRepeat: 'repeat', backgroundSize: '200px', opacity: 0.5 }} />
        <div className="bg-white rounded-2xl shadow-lg p-8 w-full max-w-md relative">
          <div className="text-center mb-8">
            <div className="text-5xl mb-3">🪴</div>
            <h1 className="text-2xl font-bold text-gray-900">Fediponics</h1>
            <p className="text-gray-500 mt-1 text-sm">
            {homeMode === 'invite_only' ? 'Signups are invite only' : 'New signups are currently closed'}
          </p>
          </div>

          {waitlistSuccess ? (
            <div className="text-center py-4 space-y-2">
              <div className="text-3xl">✉️</div>
              <p className="font-medium text-gray-800">You're on the list!</p>
              <p className="text-sm text-gray-500">We'll email you when signups open.</p>
            </div>
          ) : (
            <form onSubmit={handleWaitlistSubmit} className="space-y-4">
              <p className="text-sm text-gray-600">
                {homeMode === 'invite_only'
                  ? 'Want an invite? Leave your email and we\'ll reach out when there\'s space.'
                  : 'Want to be notified when we open? Leave your email and we\'ll reach out when there\'s space.'}
              </p>
              <div>
                <label htmlFor="waitlist-email" className="block text-sm font-medium text-gray-700 mb-1">
                  Email address
                </label>
                <input
                  id="waitlist-email"
                  type="email"
                  value={waitlistEmail}
                  onChange={(e) => setWaitlistEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent text-sm"
                  autoFocus
                />
              </div>
              {waitlistError && (
                <div className="bg-red-50 text-red-700 text-sm px-4 py-2 rounded-lg">{waitlistError}</div>
              )}
              <button
                type="submit"
                disabled={waitlistSubmitting}
                className="w-full bg-indigo-600 text-white py-2.5 rounded-lg font-medium hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {waitlistSubmitting ? 'Submitting…' : homeMode === 'invite_only' ? 'Request an invite' : 'Notify me when signups open'}
              </button>
            </form>
          )}

          <div className="mt-6 pt-5 border-t border-gray-100 text-center">
            <button
              onClick={() => setView('login')}
              className="text-sm text-indigo-600 hover:text-indigo-800 transition-colors"
            >
              Already have an account? Sign in →
            </button>
          </div>

          <p className="text-xs text-center text-gray-400 mt-4">
            Your credentials are stored locally in SQLite and never sent anywhere except your
            Mastodon instance.
          </p>
          {footer}
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen relative flex items-center justify-center p-4" style={{ backgroundColor: '#d1fae5' }}>
      <div className="absolute inset-0" style={{ backgroundImage: "url('/plant-background.png')", backgroundRepeat: 'repeat', backgroundSize: '30%', opacity: 0.5 }} />
      <div className="bg-white rounded-2xl shadow-lg p-8 w-full max-w-md relative">
        {(homeMode === 'closed' || homeMode === 'invite_only') && (
          <div className="mb-5">
            <button
              onClick={() => setView('waitlist')}
              className="text-sm text-indigo-500 hover:text-indigo-700 transition-colors"
            >
              ← Back
            </button>
          </div>
        )}

        <div className="text-center mb-8">
          <div className="text-5xl mb-3">🪴</div>
          <h1 className="text-2xl font-bold text-gray-900">Fediponics</h1>
          <p className="text-gray-500 mt-1 text-sm">
            Sign in with your Mastodon instance to manage it
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="instance" className="block text-sm font-medium text-gray-700">
                Instance URL
              </label>
              {serversLoading && (
                <span className="text-xs text-gray-400">Loading...</span>
              )}
            </div>
            <div className="relative">
              <input
                ref={inputRef}
                id="instance"
                type="text"
                value={instance}
                onChange={(e) => { setInstance(e.target.value); setRateLimited(false); setShowDropdown(true) }}
                onFocus={() => { if (servers.length > 0) setShowDropdown(true) }}
                onKeyDown={(e) => {
                  if (!showDropdown || servers.length === 0) return
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setHighlightedIndex((i) => Math.min(i + 1, servers.length - 1))
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setHighlightedIndex((i) => Math.max(i - 1, 0))
                  } else if (e.key === 'Enter' && highlightedIndex >= 0) {
                    e.preventDefault()
                    setInstance(servers[highlightedIndex])
                    setShowDropdown(false)
                    setServers([])
                  } else if (e.key === 'Tab' && highlightedIndex >= 0) {
                    e.preventDefault()
                    setInstance(servers[highlightedIndex])
                    setShowDropdown(false)
                    setServers([])
                  } else if (e.key === 'Escape') {
                    setShowDropdown(false)
                  }
                }}
                placeholder="mastodon.social"
                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent text-sm"
                disabled={loading}
                autoFocus={homeMode !== 'closed'}
                autoComplete="off"
              />
              {showDropdown && servers.length > 0 && (
                <ul
                  ref={dropdownRef}
                  className="absolute z-10 w-full mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto"
                >
                  {servers.map((domain, idx) => (
                    <li
                      key={domain}
                      ref={(el) => { if (idx === highlightedIndex) el?.scrollIntoView({ block: 'nearest' }) }}
                      onMouseDown={() => {
                        setInstance(domain)
                        setShowDropdown(false)
                        setServers([])
                      }}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      className={`px-4 py-2 text-sm cursor-pointer ${idx === highlightedIndex ? 'bg-indigo-50 text-indigo-700' : 'text-gray-700 hover:bg-indigo-50'}`}
                    >
                      {domain}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <p className="text-xs text-gray-400 mt-1">
              Enter just the domain, e.g. mastodon.social
            </p>
          </div>

          {signupMode === 'invite_only' && (
            <div>
              {!showInviteField ? (
                <button
                  type="button"
                  onClick={() => setShowInviteField(true)}
                  className="text-sm text-indigo-600 hover:text-indigo-800 transition-colors"
                >
                  Have an invite token?
                </button>
              ) : (
                <div>
                  <label htmlFor="invite" className="block text-sm font-medium text-gray-700 mb-1">
                    Invite Token
                  </label>
                  <input
                    id="invite"
                    type="text"
                    value={inviteToken}
                    onChange={(e) => setInviteToken(e.target.value)}
                    placeholder="Paste your invite token"
                    className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent text-sm font-mono"
                    disabled={loading}
                    autoFocus
                  />
                </div>
              )}
            </div>
          )}

          {signupMode === 'closed' && (
            <div className="bg-yellow-50 text-yellow-800 text-sm px-4 py-2 rounded-lg">
              New signups are currently closed. Existing users can still sign in.
            </div>
          )}

          {error && (
            <div className="bg-red-50 text-red-700 text-sm px-4 py-2 rounded-lg">{error}</div>
          )}

          <button
            type="submit"
            disabled={loading || rateLimited}
            className="w-full bg-indigo-600 text-white py-2.5 rounded-lg font-medium hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {loading ? 'Redirecting...' : 'Sign in with Mastodon'}
          </button>
        </form>

        <p className="text-xs text-center text-gray-400 mt-6">
          Your credentials are stored locally in SQLite and never sent anywhere except your
          Mastodon instance.
        </p>
        {footer}
      </div>
    </div>
  )
}
