import { unsupportedPlatformMessage } from './startOauth.ts'

// Codes the server puts in ?error= (on /signin) or ?auth_error= (elsewhere)
// when a sign-in or write-access request ends without completing.
const MESSAGES = new Map(Object.entries({
  not_staff: 'Access denied. You must be a staff member on your Mastodon instance to sign in.',
  insufficient_permissions: 'Access denied. Your account was not granted admin:read permissions by your instance.',
  blocked: 'Your account has been blocked from accessing this app.',
  signup_closed: 'New signups are currently closed.',
  invite_required: "Your instance isn't set up here yet. Connecting it needs a valid invite token.",
  invite_invalid: 'A valid invite token is required to sign in.',
  elevation_account_mismatch: 'Write access was not granted: you approved as a different Mastodon account than the one you started with. Try again with the same account.',
  link_session_changed: 'The instance was not connected: you were signed out or switched accounts before it finished. Sign in and try again.',
  oauth_cancelled: 'Nothing was changed: the request was cancelled on Mastodon.',
  oauth_state_invalid: "That didn't finish: it took longer than 10 minutes, or it ended in a different browser or app window from the one it started in. Please try again, and stay in the same window.",
  oauth_failed: 'Your Mastodon server could not complete the request. Please try again.',
  session_expired: 'Your session has ended. Sign in again, then grant write access.',
  signed_out: 'You were signed out on this device. Sign in again to continue.',
  elevate_cross_site: 'Write access can only be granted from within Fediponics. Use the "Read-only mode" button in the sidebar.',
  instance_blocked: "This Mastodon server can't be connected to this app.",
  instance_unreachable: 'Could not reach your Mastodon server to grant write access. Please try again.',
}))

export function signInErrorMessage(code: string | null, software?: string | null): string {
  if (!code) return ''
  if (code === 'unsupported_platform') return unsupportedPlatformMessage(software)
  return MESSAGES.get(code) ?? ''
}
