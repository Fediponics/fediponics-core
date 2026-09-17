import { type ReactNode, useState, useEffect, useRef, FormEvent } from 'react'
import { Link } from 'react-router-dom'
import FediponicsWordmark from 'saas_else_core/components/FediponicsWordmark'
import { useDebounce } from '../lib/useDebounce.ts'

export interface LoginProps {
  onLogin: () => void
  forceSignIn?: boolean
  // Optional content rendered at the top of the login card (e.g. a "back" button in SaaS).
  topContent?: ReactNode
}

export type SignupMode = 'open' | 'closed'

export default function Login({ onLogin: _onLogin, forceSignIn, topContent }: LoginProps) {
  const [instance, setInstance] = useState('')
  const [inviteToken, setInviteToken] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '')
  const [showInviteField, setShowInviteField] = useState(() => !!new URLSearchParams(window.location.search).get('token'))
  const [signupMode, setSignupMode] = useState<string>('open')
  // Single-instance lock (OSS deployments). When the server reports a locked
  // domain we hide the instance field and sign in to that host directly. When the
  // server requires a domain but none is configured, we block sign-in with a notice.
  const [instanceDomain, setInstanceDomain] = useState<string | null>(null)
  const [domainRequired, setDomainRequired] = useState(false)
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

  useEffect(() => {
    ;(async () => {
      try {
        const res = await fetch('/auth/signup-mode')
        if (res.ok) {
          const data = await res.json() as { mode: string; instance_domain?: string | null; instance_domain_required?: boolean }
          // The lock applies regardless of forceSignIn — a single-instance deploy
          // must pin the host on every login surface, including /signin.
          setInstanceDomain(data.instance_domain ?? null)
          setDomainRequired(!!data.instance_domain_required)
          if (data.instance_domain) setInstance(data.instance_domain)
          if (!forceSignIn && data.mode !== 'open') setSignupMode(data.mode)
        }
      } catch { /* ignore */ }
    })()
  }, [forceSignIn])

  const debouncedInstance = useDebounce(instance, 400)

  useEffect(() => {
    const raw = debouncedInstance.trim().replace(/^https?:\/\//, '').replace(/\/$/, '')
    if (!raw) { setSignupMode('open'); return }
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
          const data = await res.json() as { mode: string }
          setSignupMode(data.mode)
        }
      } catch { /* ignore */ }
    })()
    return () => controller.abort()
  }, [debouncedInstance])

  useEffect(() => {
    // No instance autocomplete when the host is locked to a single instance.
    if (instanceDomain) { setServers([]); setServersLoading(false); setShowDropdown(false); return }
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
  }, [debouncedInstance, rateLimited, instanceDomain])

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
    if (inviteToken.trim()) {
      url += `&invite=${encodeURIComponent(inviteToken.trim())}`
    }
    window.location.href = url
  }

  const footer = (
    <p className="text-xs text-center mt-3 flex items-center justify-center gap-3">
      <Link to="/about" className="text-gray-400 hover:text-gray-600 transition-colors">About</Link>
      <Link to="/faq" className="text-gray-400 hover:text-gray-600 transition-colors">FAQ</Link>
    </p>
  )

  return (
    <div className="min-h-screen relative flex items-center justify-center p-4" style={{ backgroundColor: '#d1fae5' }}>
      <div className="bg-white rounded-2xl shadow-lg p-8 w-full max-w-md relative">
        {topContent}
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
          ) : domainRequired ? (
            <div className="bg-yellow-50 text-yellow-800 text-sm px-4 py-3 rounded-lg">
              This app isn’t configured yet. The operator must set the <code className="font-mono">INSTANCE_DOMAIN</code> environment variable before anyone can sign in.
            </div>
          ) : (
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
                autoFocus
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
          )}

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
            disabled={loading || rateLimited || (domainRequired && !instanceDomain)}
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
