import { apiFetch } from './api.ts'

// Server error codes from POST /auth/login and /auth/link that are machine
// identifiers rather than sentences.
const ERROR_MESSAGES: Record<string, string> = {
  instance_not_allowed: 'This app only accepts sign-ins from its configured Mastodon instance.',
  instance_not_configured: 'Sign-in is disabled until the administrator configures INSTANCE_DOMAIN.',
  instance_already_configured: 'This app is already set up for a different Mastodon instance.',
}

const FALLBACK = 'Could not start sign-in. Please try again.'

// Starts an OAuth flow and sends the browser to the instance's authorize
// page. Sign-in is a POST (via apiFetch, so it carries the CSRF header)
// rather than a plain link, because a cross-site page can't make that
// request — see POST /auth/login. Resolves with an error message if the
// server refused; on success the page navigates away.
export async function startOauth(path: '/auth/login' | '/auth/link', body: Record<string, string>): Promise<string | null> {
  try {
    const res = await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => null) as { url?: string; error?: string } | null
    if (!res.ok || !data?.url) {
      const code = data?.error
      return (code && ERROR_MESSAGES[code]) ?? code ?? FALLBACK
    }
    window.location.href = data.url
    return null
  } catch {
    return FALLBACK
  }
}
