import type { Request, Response, NextFunction } from 'express'
import db, { hashSessionId, SESSION_MAX_AGE_SECONDS, OAUTH_STATE_TTL_SECONDS } from './db/index.js'
import { getAppSetting } from './db/app-settings.js'

// __Host- blocks cookie tossing from sibling subdomains; it needs Secure, so HTTP dev keeps the old name.
const HOST_COOKIE = '__Host-session'
const LEGACY_COOKIE = 'session'

// NODE_ENV covers a production box whose proxy doesn't send X-Forwarded-Proto.
function isSecure(req: Request): boolean {
  return req.secure || process.env.NODE_ENV === 'production'
}

export function getCookie(req: Request, name: string): string | null {
  const cookieHeader = req.headers.cookie
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=')
    if (eqIdx === -1) continue
    const key = part.slice(0, eqIdx).trim()
    const val = part.slice(eqIdx + 1).trim()
    if (key === name) return val || null
  }
  return null
}

// Only pre-rename sessions (migration 012) may use the old cookie.
function isPreRenameSession(sessionId: string): boolean {
  const cutoff = Number(getAppSetting('legacy_session_cookie_cutoff') ?? 0)
  return db.prepare('SELECT 1 FROM sessions WHERE id = ? AND created_at < ?').get(hashSessionId(sessionId), cutoff) !== undefined
}

export function getSessionIdFromRequest(req: Request): string | null {
  if (!isSecure(req)) return getCookie(req, LEGACY_COOKIE)
  const id = getCookie(req, HOST_COOKIE)
  if (id) return id
  const legacy = getCookie(req, LEGACY_COOKIE)
  return legacy && isPreRenameSession(legacy) ? legacy : null
}

// append, not setHeader: the OAuth callback sets other cookies on the same response.
export function setSessionCookie(req: Request, res: Response, sessionId: string): void {
  if (!isSecure(req)) {
    res.append('Set-Cookie', `${LEGACY_COOKIE}=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`)
    return
  }
  res.append('Set-Cookie', `${HOST_COOKIE}=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}; Secure`)
  res.append('Set-Cookie', `${LEGACY_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`)
}

export function clearSessionCookie(req: Request, res: Response): void {
  res.append('Set-Cookie', `${LEGACY_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`)
  if (isSecure(req)) res.append('Set-Cookie', `${HOST_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure`)
}

// Moves pre-rename sessions to the __Host- cookie without signing anyone out.
export function upgradeLegacySessionCookie(req: Request, res: Response, next: NextFunction): void {
  if (isSecure(req) && !getCookie(req, HOST_COOKIE)) {
    const legacy = getCookie(req, LEGACY_COOKIE)
    if (legacy && isPreRenameSession(legacy)) setSessionCookie(req, res, legacy)
  }
  next()
}

// Binds an OAuth `state` to the browser that started the flow. Without it,
// anyone could start /auth/login themselves and hand a victim the resulting
// /auth/callback?code=…&state=… link to complete in the victim's browser.
// One cookie per flow (named after its state) so two sign-ins in different
// tabs don't clobber each other. Scoped to the callback path and lives no
// longer than the pending state itself. SameSite=Lax still sends it on the
// top-level GET redirect back from Mastodon.
export function oauthStateCookieName(state: string): string {
  return `oauth_state_${state}`
}

export function setOauthStateCookie(req: Request, res: Response, state: string): void {
  const secure = (req.secure || process.env.NODE_ENV === 'production') ? '; Secure' : ''
  res.append(
    'Set-Cookie',
    `${oauthStateCookieName(state)}=1; HttpOnly; SameSite=Lax; Path=/auth/callback; Max-Age=${OAUTH_STATE_TTL_SECONDS}${secure}`
  )
}

// Marked used, not deleted, so a reload isn't mistaken for another browser.
export const OAUTH_STATE_USED = 'used'

export function markOauthStateCookieUsed(req: Request, res: Response, state: string): void {
  const secure = (req.secure || process.env.NODE_ENV === 'production') ? '; Secure' : ''
  res.append(
    'Set-Cookie',
    `${oauthStateCookieName(state)}=${OAUTH_STATE_USED}; HttpOnly; SameSite=Lax; Path=/auth/callback; Max-Age=${OAUTH_STATE_TTL_SECONDS}${secure}`
  )
}
