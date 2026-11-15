import { apiFetch } from './api.ts'

// Server error codes from POST /auth/login and /auth/link that are machine
// identifiers rather than sentences.
const ERROR_MESSAGES = new Map(Object.entries({
  instance_not_allowed: 'This app only accepts sign-ins from its configured Mastodon instance.',
  instance_not_configured: 'Sign-in is disabled until the administrator configures INSTANCE_DOMAIN.',
  instance_already_configured: 'This app is already set up for a different Mastodon instance.',
  instance_blocked: "This Mastodon server can't be connected to this app.",
}))

const FALLBACK = 'Could not start sign-in. Please try again.'

// Display names for nodeinfo software ids; others are shown capitalized.
const SOFTWARE_NAMES = new Map(Object.entries({
  misskey: 'Misskey', sharkey: 'Sharkey', cherrypick: 'CherryPick', iceshrimp: 'Iceshrimp',
  firefish: 'Firefish', pleroma: 'Pleroma', akkoma: 'Akkoma', gotosocial: 'GoToSocial',
  pixelfed: 'Pixelfed', peertube: 'PeerTube', lemmy: 'Lemmy', friendica: 'Friendica',
}))

// Also used for the ?error=unsupported_platform&software= sign-in redirect, so
// the name is validated like the server does before it's shown.
export function unsupportedPlatformMessage(software: string | null | undefined): string {
  const name = software && /^[a-z0-9._-]{1,64}$/.test(software)
    ? SOFTWARE_NAMES.get(software) ?? software.charAt(0).toUpperCase() + software.slice(1)
    : 'This server'
  return `${name} isn't supported yet. Fediponics currently works with Mastodon servers only.`
}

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
    const data = await res.json().catch(() => null) as { url?: string; error?: string; software?: string } | null
    if (!res.ok || !data?.url) {
      const code = data?.error
      if (code === 'unsupported_platform') return unsupportedPlatformMessage(data?.software)
      return (code && ERROR_MESSAGES.get(code)) ?? code ?? FALLBACK
    }
    window.location.href = data.url
    return null
  } catch {
    return FALLBACK
  }
}
