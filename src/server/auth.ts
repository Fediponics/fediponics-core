import * as Sentry from '@sentry/node'
import { Router, Request, Response } from 'express'
import db, { createSession, deleteToken, getSessionById, getOrCreateScannerConfig, SESSION_MAX_AGE_SECONDS, consumeInviteToken, anyUsersExist, getHomeSignupMode, createAppUser, getLinkedInstances, upsertToken, getInstanceByUrl, insertInstance, updateInstanceCredentials, clearInstanceCredentials, addWaitlistEmail, setInstanceActiveUsers, createPendingOauthState, consumePendingOauthState, savePendingInvite, consumePendingInvite, sweepPendingOauth, setTokenColor, getScannerUserIntent, getScannerPreferredTokenId, setScannerPreferredToken } from './db/index.js'
import { stopScanner } from './scanner.js'
import { isPrivateHost, assertPublicHostname, SsrfBlockedError, instanceFetch, ALLOW_TEST_INSTANCE } from './ssrf.js'
import { tokenHasScope } from '../shared/scope.js'

const router = Router()

const SERVER_PORT = process.env.PORT ?? '3000'
const APP_URL = process.env.APP_URL
const REDIRECT_URI = APP_URL ? `${APP_URL}/auth/callback` : `http://localhost:${SERVER_PORT}/auth/callback`
const FRONTEND_URL = APP_URL ?? 'http://localhost:5173'
// New signups get READ_SCOPES only — the user must explicitly elevate to gain
// write capability via /auth/elevate. The app itself is registered with the
// union (FULL_SCOPES) so Mastodon allows either subset at authorize time
// without re-registration.
const READ_SCOPES = 'read admin:read'
const FULL_SCOPES = 'read write:statuses admin:read admin:write'
const APP_REGISTER_SCOPES = FULL_SCOPES
const MASTODON_TIMEOUT_MS = 10_000
const APP_NAME = 'Fediponics'

// A safe return_to must be a same-origin path: starts with a single `/`, no
// scheme, no authority. We reject backslashes because URL parsers normalize
// them to forward slashes (so `/\evil.com` would resolve to `//evil.com` and
// thus cross-origin). Also reject control chars / whitespace which some
// browsers strip before parsing, potentially changing the meaning.
function isSafeReturnTo(path: string | null | undefined): path is string {
  if (typeof path !== 'string') return false
  if (path.length === 0 || path.length > 2048) return false
  if (!path.startsWith('/')) return false
  if (path.startsWith('//')) return false
  if (path.startsWith('/\\')) return false
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f\\]/.test(path)) return false
  return true
}

// Compare scope strings as sets so reordering or whitespace doesn't trigger an
// unnecessary re-registration of the OAuth app. Returns false when `a` is null
// (post-migration state) so existing instances re-register once on next login.
function scopesEqual(a: string | null, b: string): boolean {
  if (a == null) return false
  const norm = (s: string) => s.trim().split(/\s+/).sort().join(' ')
  return norm(a) === norm(b)
}

function fetchAndCacheActiveUsers(instanceId: number, instanceUrl: string): void {
  instanceFetch(`${instanceUrl}/api/v2/instance`, { signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS) })
    .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
    .then(data => {
      const count = (data as { usage?: { users?: { active_month?: number } } })?.usage?.users?.active_month
      if (typeof count === 'number') setInstanceActiveUsers(instanceId, count)
    })
    .catch(err => console.error(`[auth] active_users fetch failed for ${instanceUrl}:`, err))
}

function normalizeInstanceUrl(raw: string): string {
  let url = raw.trim().toLowerCase()
  if (!url.startsWith('http')) url = `https://${url}`
  url = url.replace(/\/$/, '')
  // The login form strips the http(s):// prefix before sending, so the
  // test instance URL arrives scheme-less and gets https:// forced on it.
  // Re-map it back to the ALLOW_TEST_INSTANCE value (which may be http://)
  // so that all subsequent checks and fetches use the correct scheme.
  if (ALLOW_TEST_INSTANCE) {
    const testHttps = ALLOW_TEST_INSTANCE.replace(/^http:\/\//, 'https://')
    if (url === testHttps) return ALLOW_TEST_INSTANCE
  }
  return url
}

export function getSessionIdFromRequest(req: Request): string | null {
  const cookieHeader = req.headers.cookie
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=')
    if (eqIdx === -1) continue
    const key = part.slice(0, eqIdx).trim()
    const val = part.slice(eqIdx + 1).trim()
    if (key === 'session') return val || null
  }
  return null
}

// Used by /auth/elevate, /auth/downgrade, /auth/credentials/* and other
// session-gated routes. Declared above its callers so readers scanning
// top-down don't hit a forward reference.
function requireSession(req: Request, res: Response) {
  const sessionId = getSessionIdFromRequest(req)
  if (!sessionId) { res.status(401).json({ error: 'Not authenticated' }); return null }
  const session = getSessionById(sessionId)
  if (!session) { res.status(401).json({ error: 'Not authenticated' }); return null }
  return session
}

// GET /auth/status
router.get('/status', (req: Request, res: Response) => {
  const sessionId = getSessionIdFromRequest(req)
  if (!sessionId) {
    res.json({ authenticated: false })
    return
  }
  const session = getSessionById(sessionId)
  if (!session) {
    res.json({ authenticated: false })
    return
  }
  const appRoleRow = session.token.app_user_id
    ? db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(session.token.app_user_id) as { role: string } | undefined
    : undefined
  const linked_instances = session.token.app_user_id
    ? getLinkedInstances(session.token.app_user_id)
    : [{ token_id: session.token.id, instance_url: session.instance.instance_url, username: session.token.username, display_name: null, color: null }]
  res.json({
    authenticated: true,
    instance_url: session.instance.instance_url,
    username: session.token.username,
    scope: session.token.scope,
    app_role: appRoleRow?.role ?? 'user',
    linked_instances,
  })
})

// GET /auth/signup-mode?instance=...
router.get('/signup-mode', (_req: Request, res: Response) => {
  res.json({ mode: anyUsersExist() ? getHomeSignupMode() : 'open' })
})

// POST /auth/waitlist
router.post('/waitlist', (req: Request, res: Response) => {
  const { email } = req.body as { email?: unknown }
  if (typeof email !== 'string' || !email.includes('@') || email.length > 254) {
    res.status(400).json({ error: 'Invalid email address' })
    return
  }
  const { duplicate } = addWaitlistEmail(email.trim().toLowerCase())
  res.json({ ok: true, duplicate })
})

// GET /auth/login?instance=mastodon.social[&invite=TOKEN]
router.get('/login', async (req: Request, res: Response) => {
  try {
  const rawInstance = req.query.instance as string
  if (!rawInstance) {
    res.status(400).json({ error: 'Missing instance parameter' })
    return
  }

  const instanceUrl = normalizeInstanceUrl(rawInstance)

  let parsedUrl: URL
  try {
    parsedUrl = new URL(instanceUrl)
  } catch {
    res.status(400).json({ error: 'Invalid instance URL' })
    return
  }
  const isTestInstance = ALLOW_TEST_INSTANCE != null && instanceUrl === ALLOW_TEST_INSTANCE
  if (!isTestInstance) {
    if (parsedUrl.protocol !== 'https:') {
      res.status(400).json({ error: 'Instance URL must use HTTPS' })
      return
    }
    if (isPrivateHost(parsedUrl.hostname)) {
      res.status(400).json({ error: 'Invalid instance URL' })
      return
    }
    try {
      await assertPublicHostname(parsedUrl.hostname)
    } catch (err) {
      if (err instanceof SsrfBlockedError) { res.status(400).json({ error: 'Invalid instance URL' }); return }
      throw err
    }
  }

  let instance = getInstanceByUrl(instanceUrl)

  if (!instance || !instance.client_id || !scopesEqual(instance.registered_scope, APP_REGISTER_SCOPES)) {
    const regRes = await instanceFetch(`${instanceUrl}/api/v1/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
      body: JSON.stringify({
        client_name: APP_NAME,
        redirect_uris: REDIRECT_URI,
        scopes: APP_REGISTER_SCOPES,
        website: APP_URL ?? `http://localhost:${SERVER_PORT}`,
      }),
    })

    if (!regRes.ok) {
      res.status(502).json({ error: `Failed to register app with ${instanceUrl}` })
      return
    }

    const regData = (await regRes.json()) as { client_id: string; client_secret: string }
    if (!instance) {
      instance = insertInstance(instanceUrl, regData.client_id, regData.client_secret, APP_REGISTER_SCOPES)
    } else {
      updateInstanceCredentials(instance.id, regData.client_id, regData.client_secret, APP_REGISTER_SCOPES)
      instance = { ...instance, client_id: regData.client_id, client_secret: regData.client_secret, registered_scope: APP_REGISTER_SCOPES }
    }
  }

  sweepPendingOauth()
  const state = createPendingOauthState(instance.id, READ_SCOPES)

  const inviteToken = req.query.invite as string | undefined
  if (inviteToken) savePendingInvite(state, inviteToken)

  const authUrl =
    `${instanceUrl}/oauth/authorize` +
    `?client_id=${instance.client_id}` +
    `&scope=${encodeURIComponent(READ_SCOPES)}` +
    `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}` +
    `&response_type=code` +
    `&state=${state}`

  res.redirect(authUrl)
  } catch (err) {
    console.error('[auth] login error:', err)
    Sentry.captureException(err)
    if (!res.headersSent) res.status(500).json({ error: 'Internal server error' })
  }
})

// GET /auth/elevate?return_to=/path — upgrade current token to FULL_SCOPES.
// Requires an authenticated session. On callback, the existing token row gets
// its access_token + scope replaced in place via upsertToken matching on
// (instance_id, username).
router.get('/elevate', (req: Request, res: Response) => {
  const session = requireSession(req, res)
  if (!session) return

  const rawReturn = typeof req.query.return_to === 'string' ? req.query.return_to : null
  const returnTo = isSafeReturnTo(rawReturn) ? rawReturn : '/'

  sweepPendingOauth()
  const state = createPendingOauthState(session.instance.id, FULL_SCOPES, returnTo)

  const authUrl =
    `${session.instance.instance_url}/oauth/authorize` +
    `?client_id=${session.instance.client_id}` +
    `&scope=${encodeURIComponent(FULL_SCOPES)}` +
    `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}` +
    `&response_type=code` +
    `&state=${state}`

  res.redirect(authUrl)
})

// Best-effort revocation of an access token at Mastodon. Used by downgrade
// so the next /auth/login (or /auth/elevate) re-prompts for consent rather
// than Mastodon silently re-issuing a token under the prior authorization.
// Errors are logged and swallowed — local cleanup must still proceed if
// Mastodon is unreachable.
//
// Body is form-encoded per RFC 7009. Mastodon's Doorkeeper accepts
// application/x-www-form-urlencoded; sending JSON works on some versions but
// is non-spec and has been observed to be silently ignored — leaving the
// user's prior authorization intact and defeating the point of the revoke.
async function revokeMastodonToken(
  instanceUrl: string, clientId: string, clientSecret: string, accessToken: string,
): Promise<boolean> {
  try {
    const res = await instanceFetch(`${instanceUrl}/oauth/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, token: accessToken }).toString(),
    })
    if (!res.ok) {
      console.warn(`[auth] Mastodon /oauth/revoke returned ${res.status} for ${instanceUrl}`)
      return false
    }
    return true
  } catch (err) {
    console.warn(`[auth] Mastodon /oauth/revoke failed for ${instanceUrl}:`, err)
    return false
  }
}

// POST /auth/downgrade — revoke the token at Mastodon, then delete it
// locally. Revoking clears Mastodon's stored authorization for this user, so
// a subsequent /auth/login or /auth/elevate actually re-prompts for consent
// instead of being silently re-issued under the prior grant.
//
// Mirrors /auth/logout: only stop the instance scanner if ephemeral mode is
// on, since otherwise the scanner is driven by a separate preferred token
// and shouldn't be killed when one user downgrades their own session.
router.post('/downgrade', async (req: Request, res: Response) => {
  const session = requireSession(req, res)
  if (!session) return
  // client_id/secret are nullable on the type but must be set in practice for
  // a session to exist (OAuth completed). Guard anyway and skip revoke if
  // somehow missing — local cleanup still has to run. Default false so a
  // skipped revoke doesn't silently report success to the caller.
  let revoked = false
  if (session.instance.client_id && session.instance.client_secret) {
    revoked = await revokeMastodonToken(
      session.instance.instance_url,
      session.instance.client_id,
      session.instance.client_secret,
      session.token.access_token,
    )
  }
  deleteToken(session.token.id)
  if (getOrCreateScannerConfig(session.instance.id).ephemeral_token_mode) {
    stopScanner(session.instance.id)
  }
  res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
  // revoked=false means local cleanup succeeded but Mastodon may silently
  // re-issue a token under the prior grant on next /auth/login. UI surfaces
  // this as a soft warning so the user can manually revoke in Mastodon.
  res.json({ ok: true, revoked })
})

// GET /auth/callback?code=...&state=...
router.get('/callback', async (req: Request, res: Response) => {
  try {
  const { code, state } = req.query as { code?: string; state?: string }

  if (!code || !state) {
    res.status(400).send('Missing code or state')
    return
  }

  const pending = consumePendingOauthState(state)
  if (!pending) {
    res.status(400).send('Invalid OAuth state — possible CSRF attack')
    return
  }
  const instanceRow = db.prepare('SELECT instance_url FROM instances WHERE id = ?').get(pending.instance_id) as { instance_url: string } | undefined
  if (!instanceRow) {
    res.status(400).send('Invalid OAuth state — possible CSRF attack')
    return
  }
  const instance = getInstanceByUrl(instanceRow.instance_url)
  if (!instance) {
    res.status(400).send('Invalid OAuth state — possible CSRF attack')
    return
  }

  // RFC 6749 §4.1.3: the token endpoint expects application/x-www-form-urlencoded.
  // Mastodon's Doorkeeper accepts JSON in practice, but matching the revoke
  // endpoint's form encoding keeps this code consistent and avoids relying on
  // a non-spec behavior that some forks or future versions may drop.
  const tokenRes = await instanceFetch(`${instance.instance_url}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
    body: new URLSearchParams({
      client_id: instance.client_id ?? '',
      client_secret: instance.client_secret ?? '',
      redirect_uri: REDIRECT_URI,
      grant_type: 'authorization_code',
      code,
      scope: pending.requested_scope ?? READ_SCOPES,
    }).toString(),
  })

  if (!tokenRes.ok) {
    const errBody = await tokenRes.text().catch(() => '(unreadable)')
    console.error('Token exchange failed', tokenRes.status, errBody, 'redirect_uri:', REDIRECT_URI)
    res.status(502).send('Failed to exchange code for token')
    return
  }

  const tokenData = (await tokenRes.json()) as {
    access_token: string
    token_type: string
    scope: string
  }

  // Verify credentials before writing anything to the DB
  const verifyRes = await instanceFetch(`${instance.instance_url}/api/v1/accounts/verify_credentials`, {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
    signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
  })
  if (!verifyRes.ok) {
    res.status(502).send('Failed to verify account credentials with Mastodon')
    return
  }

  const account = await verifyRes.json() as { username?: string; display_name?: string; role?: { name?: string; permissions?: string } }
  const username = account.username ?? ''

  // Resolve current session first — needed for both the signup check and app_user_id linking.
  const currentSession = getSessionById(getSessionIdFromRequest(req) ?? '')

  // Elevation safety check: an elevation flow (identified by return_to being
  // set on the pending state) must complete as the SAME Mastodon user the
  // session belongs to. Otherwise a user logged into Mastodon as someone else
  // could accidentally have the wrong account's token written under the
  // current session's app_user_id, silently swapping identities and granting
  // write scope to the wrong token.
  //
  // Runs before the admin:read / not_staff / blocked checks so that picking
  // the wrong Mastodon account during an elevation reports the precise
  // reason (account mismatch) instead of being masked by a missing-scope or
  // role error from the wrong account's grant.
  //
  // Compared case-insensitively (Mastodon handles ARE case-insensitive) and
  // skipped when the session's stored username is missing — legacy tokens
  // from before username storage was added shouldn't be locked out of
  // elevation just because we never recorded their handle.
  const sessionUsername = currentSession?.token.username
  if (pending.return_to != null && currentSession != null
      && sessionUsername != null && sessionUsername.length > 0
      && username.length > 0
      && currentSession.token.instance_id === instance.id
      && sessionUsername.toLowerCase() !== username.toLowerCase()) {
    res.redirect(`${FRONTEND_URL}/?error=elevation_account_mismatch`)
    return
  }

  if (!tokenHasScope(tokenData.scope, 'admin:read')) {
    res.redirect(`${FRONTEND_URL}/?error=insufficient_permissions`)
    return
  }

  let perms: bigint
  try { perms = BigInt(account.role?.permissions ?? '0') } catch { perms = 0n }
  if (perms === 0n) {
    res.redirect(`${FRONTEND_URL}/?error=not_staff`)
    return
  }

  const blocked = db.prepare('SELECT 1 FROM blocked_app_users WHERE username = ? AND instance_url = ?').get(username, instance.instance_url)
  if (blocked) {
    res.redirect(`${FRONTEND_URL}/?error=blocked`)
    return
  }

  // Resolve the app_user_id early so we can check for an existing role.
  const existingTokenEarly = db.prepare('SELECT app_user_id FROM tokens WHERE instance_id = ? AND username = ?').get(instance.id, username) as { app_user_id: number | null } | undefined
  const earlyAppUserId = currentSession?.token.app_user_id ?? existingTokenEarly?.app_user_id ?? null

  // Signup mode check: only applies to users who have no existing role AND no current session.
  // If a session exists the user is already in the app and is just adding another instance.
  const existingRole = earlyAppUserId
    ? db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(earlyAppUserId) as { role: string } | undefined
    : undefined
  if (!existingRole && !currentSession) {
    const mode = anyUsersExist() ? getHomeSignupMode() : 'open'
    if (mode === 'closed') {
      res.redirect(`${FRONTEND_URL}/?error=signup_closed`)
      return
    }
    if (mode === 'invite_only') {
      const pendingInvite = consumePendingInvite(state)
      if (!pendingInvite || !consumeInviteToken(pendingInvite, `@${username}@${new URL(instance.instance_url).hostname}`)) {
        res.redirect(`${FRONTEND_URL}/?error=invite_required`)
        return
      }
    }
  }

  // Determine app_user_id: inherit from current session (adding an instance) or
  // from an existing token for this (instance, username), else create a new identity.
  const appUserId = earlyAppUserId ?? createAppUser()

  // Backfill app_user_id on the current session's token if it pre-dates this feature,
  // so that the instance the user was already logged into gets linked too.
  if (currentSession != null && currentSession.token.app_user_id == null) {
    db.prepare('UPDATE tokens SET app_user_id = ? WHERE id = ?').run(appUserId, currentSession.token.id)
  }

  const tokenId = upsertToken(
    instance.id, username, tokenData.access_token, tokenData.token_type, tokenData.scope,
    account.display_name ?? null, account.role?.name ?? null, appUserId
  )

  // Self-heal scanner state for the anointed user.
  //
  // (1) Re-pin: if their previous token row was deleted (ephemeral logout
  //     or downgrade clears preferred_token_id to satisfy the FK), point
  //     the pin at the freshly-upserted token so the scanner keeps using
  //     the same identity.
  //
  // (2) Auto-elevate: if the scanner needs admin:write (any auto-action
  //     enabled) or write:statuses (welcome posts enabled) and this new
  //     token lacks that specific scope, transparently bounce the user
  //     through /auth/elevate to upgrade. Skipped when the callback was
  //     itself an elevation (return_to set) so we don't loop on partial
  //     grants. Username compared case-insensitively — Mastodon's handles
  //     are case-insensitive even if a given verify_credentials response
  //     happens to differ in case.
  // Both sides require a non-empty handle: an empty `scanner_user_handle`
  // (DB never writes this, but defensiveness) must never match an empty
  // username (Mastodon shouldn't return one but the verify_credentials
  // response is untrusted) and trigger spurious re-pinning / auto-elevation.
  const intent = getScannerUserIntent(instance.id)
  const isAnointedUser = intent.scanner_user_handle != null
    && intent.scanner_user_handle.length > 0
    && username.length > 0
    && intent.scanner_user_handle.toLowerCase() === username.toLowerCase()
  if (isAnointedUser) {
    const currentPin = getScannerPreferredTokenId(instance.id)
    if (currentPin !== tokenId) setScannerPreferredToken(instance.id, tokenId)
  }

  const instStats = db.prepare('SELECT active_users FROM instances WHERE id = ?').get(instance.id) as { active_users: number | null } | undefined
  if (instStats?.active_users == null) {
    fetchAndCacheActiveUsers(instance.id, instance.instance_url)
  }

  // Assign app role: owner if none exists yet, else keep existing or default to 'user'
  if (!existingRole) {
    const ownerExists = db.prepare("SELECT 1 FROM app_user_roles WHERE role = 'owner'").get()
    const appRole = ownerExists ? 'user' : 'owner'
    db.prepare('INSERT OR IGNORE INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(appUserId, appRole)
  }

  // Create a browser session and set cookie
  const sessionId = createSession(tokenId)
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  res.setHeader(
    'Set-Cookie',
    `session=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`
  )
  const dest = isSafeReturnTo(pending.return_to) ? pending.return_to : '/'

  // Auto-elevate is suppressed in ephemeral mode: the scanner's intent is to
  // hold no long-lived credential, scans are triggered externally with a BYO
  // admin token, and the session's stored token gets deleted at logout
  // anyway. Widening its scope wouldn't help the scanner and would directly
  // contradict the "minimum scope held by the app" reason the operator
  // turned ephemeral mode on.
  if (pending.return_to == null && isAnointedUser && !intent.ephemeral_token_mode) {
    const missingAdminWrite = intent.scanner_needs_admin_write && !tokenHasScope(tokenData.scope, 'admin:write')
    const missingWriteStatuses = intent.scanner_needs_write_statuses && !tokenHasScope(tokenData.scope, 'write:statuses')
    if (missingAdminWrite || missingWriteStatuses) {
      res.redirect(`/auth/elevate?return_to=${encodeURIComponent(dest)}`)
      return
    }
  }

  res.redirect(`${FRONTEND_URL}${dest}`)
  } catch (err) {
    console.error('[auth] callback error:', err)
    Sentry.captureException(err)
    if (!res.headersSent) res.status(500).send('Internal server error')
  }
})

// POST /auth/switch — switch active instance (must share app_user_id)
router.post('/switch', (req: Request, res: Response) => {
  const sessionId = getSessionIdFromRequest(req)
  if (!sessionId) { res.status(401).json({ error: 'Not authenticated' }); return }
  const session = getSessionById(sessionId)
  if (!session) { res.status(401).json({ error: 'Not authenticated' }); return }

  const { token_id } = req.body as { token_id?: number }
  if (!token_id) { res.status(400).json({ error: 'Missing token_id' }); return }

  const target = db
    .prepare('SELECT id, app_user_id FROM tokens WHERE id = ?')
    .get(token_id) as { id: number; app_user_id: number | null } | undefined

  if (!target || target.app_user_id === null || target.app_user_id !== session.token.app_user_id) {
    res.status(403).json({ error: 'Cannot switch to this instance' })
    return
  }

  const newSessionId = createSession(token_id)
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  res.setHeader('Set-Cookie', `session=${newSessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`)
  res.json({ ok: true })
})

// POST /auth/logout
router.post('/logout', (req: Request, res: Response) => {
  const sessionId = getSessionIdFromRequest(req)
  if (sessionId) {
    // In ephemeral_token_mode the OAuth token must not outlive the session,
    // so we delete the token (and any sessions referencing it) instead of
    // just the cookie's session. Other admins of the same instance keep
    // their own tokens — we only nuke the one tied to THIS session.
    //
    // We intentionally do NOT revoke the token at Mastodon here (unlike
    // /auth/downgrade). Ephemeral users re-login frequently; revoking at
    // Mastodon would force a full consent screen each time. The ephemeral
    // contract is "no stored credential in this app after logout", not
    // "no grant at Mastodon". /auth/downgrade explicitly revokes because
    // its purpose is to clear the authorization so the next login re-prompts.
    const session = getSessionById(sessionId)
    if (session) {
      if (getOrCreateScannerConfig(session.instance.id).ephemeral_token_mode) {
        deleteToken(session.token.id)
        stopScanner(session.instance.id)
      }
      // Sweep all sessions for every instance linked under the same app user.
      // The cookie is being cleared anyway, so dangling sessions for other
      // instances would be unreachable — clean them up now.
      if (session.token.app_user_id != null) {
        db.prepare(`
          DELETE FROM sessions WHERE token_id IN (
            SELECT id FROM tokens WHERE app_user_id = ?
          )
        `).run(session.token.app_user_id)
      } else {
        db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId)
      }
    }
  }
  res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
  res.json({ ok: true })
})

// DELETE /auth/credentials/user — delete only this user's token, sessions, and app role
router.delete('/credentials/user', (req: Request, res: Response) => {
  const session = requireSession(req, res)
  if (!session) return
  const { id: token_id, app_user_id } = session.token
  db.transaction(() => {
    db.prepare('DELETE FROM sessions WHERE token_id = ?').run(token_id)
    db.prepare('DELETE FROM tokens WHERE id = ?').run(token_id)
    // Clean up the role only if this was the last token for this app user
    if (app_user_id) {
      const remaining = (db.prepare('SELECT COUNT(*) as cnt FROM tokens WHERE app_user_id = ?').get(app_user_id) as { cnt: number }).cnt
      if (remaining === 0) db.prepare('DELETE FROM app_user_roles WHERE app_user_id = ?').run(app_user_id)
    }
  })()

  res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
  res.json({ ok: true })
})

// DELETE /auth/credentials/token/:token_id — disconnect a specific linked instance (must belong to same app_user_id)
router.delete('/credentials/token/:token_id', (req: Request, res: Response) => {
  const session = requireSession(req, res)
  if (!session) return
  const { app_user_id } = session.token
  if (!app_user_id) { res.status(400).json({ error: 'No app user associated with session' }); return }

  const target_token_id = parseInt(req.params.token_id as string, 10)
  if (isNaN(target_token_id)) { res.status(400).json({ error: 'Invalid token id' }); return }

  const target = db.prepare('SELECT id, instance_id FROM tokens WHERE id = ? AND app_user_id = ?').get(target_token_id, app_user_id) as { id: number; instance_id: number } | undefined
  if (!target) { res.status(404).json({ error: 'Token not found' }); return }

  db.transaction(() => {
    db.prepare('DELETE FROM sessions WHERE token_id = ?').run(target_token_id)
    db.prepare('DELETE FROM tokens WHERE id = ?').run(target_token_id)

    const remaining = (db.prepare('SELECT COUNT(*) as cnt FROM tokens WHERE app_user_id = ?').get(app_user_id) as { cnt: number }).cnt
    if (remaining === 0) db.prepare('DELETE FROM app_user_roles WHERE app_user_id = ?').run(app_user_id)

    const instanceTokens = (db.prepare('SELECT COUNT(*) as cnt FROM tokens WHERE instance_id = ?').get(target.instance_id) as { cnt: number }).cnt
    if (instanceTokens === 0) clearInstanceCredentials(target.instance_id)
  })()

  const isCurrentToken = target_token_id === session.token.id
  if (isCurrentToken) res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
  res.json({ ok: true, logged_out: isCurrentToken })
})

// PATCH /auth/credentials/token/:token_id/color — set the per-user color for a linked instance
router.patch('/credentials/token/:token_id/color', (req: Request, res: Response) => {
  const session = requireSession(req, res)
  if (!session) return
  const { app_user_id } = session.token
  if (!app_user_id) { res.status(400).json({ error: 'No app user associated with session' }); return }

  const target_token_id = parseInt(req.params.token_id as string, 10)
  if (isNaN(target_token_id)) { res.status(400).json({ error: 'Invalid token id' }); return }

  const { color } = req.body as { color?: unknown }
  let normalized: string | null
  if (color === null) {
    normalized = null
  } else if (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) {
    normalized = color.toLowerCase()
  } else {
    res.status(400).json({ error: 'color must be a #rrggbb hex string or null' })
    return
  }

  if (!setTokenColor(target_token_id, app_user_id, normalized)) {
    res.status(404).json({ error: 'Token not found' })
    return
  }
  res.json({ ok: true, color: normalized })
})

const deleteInstanceData = db.transaction((instance_id: number, instance_url: string) => {
  db.prepare('DELETE FROM sessions WHERE token_id IN (SELECT id FROM tokens WHERE instance_id = ?)').run(instance_id)
  db.prepare('DELETE FROM tokens WHERE instance_id = ?').run(instance_id)
  db.prepare('DELETE FROM bot_scanner_config WHERE instance_id = ?').run(instance_id)
  db.prepare('DELETE FROM blocked_app_users WHERE instance_url = ?').run(instance_url)
  db.prepare('DELETE FROM instance_settings WHERE instance_url = ?').run(instance_url)
  db.prepare(`DELETE FROM pending_oauth_invites WHERE oauth_state IN (SELECT oauth_state FROM pending_oauth_states WHERE instance_id = ?)`).run(instance_id)
  db.prepare('DELETE FROM pending_oauth_states WHERE instance_id = ?').run(instance_id)
  db.prepare('DELETE FROM instances WHERE id = ?').run(instance_id)
})

// DELETE /auth/credentials/instance — delete all data for the current session's Mastodon instance
router.delete('/credentials/instance', (req: Request, res: Response) => {
  const session = requireSession(req, res)
  if (!session) return
  const appRoleRow = session.token.app_user_id
    ? db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(session.token.app_user_id) as { role: string } | undefined
    : undefined
  if (appRoleRow?.role !== 'owner' && appRoleRow?.role !== 'admin') {
    res.status(403).json({ error: 'Only admins and owners can perform this action' })
    return
  }

  deleteInstanceData(session.token.instance_id, session.instance.instance_url)
  res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
  res.json({ ok: true })
})

// DELETE /auth/credentials/instance/:token_id — delete all data for a linked instance by token_id (admin/owner only)
router.delete('/credentials/instance/:token_id', (req: Request, res: Response) => {
  const session = requireSession(req, res)
  if (!session) return
  const { app_user_id } = session.token
  const appRoleRow = app_user_id
    ? db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(app_user_id) as { role: string } | undefined
    : undefined
  if (appRoleRow?.role !== 'owner' && appRoleRow?.role !== 'admin') {
    res.status(403).json({ error: 'Only admins and owners can perform this action' })
    return
  }

  const target_token_id = parseInt(req.params.token_id as string, 10)
  if (isNaN(target_token_id)) { res.status(400).json({ error: 'Invalid token id' }); return }

  const target = db.prepare(`
    SELECT t.instance_id, i.instance_url FROM tokens t
    JOIN instances i ON i.id = t.instance_id
    WHERE t.id = ? AND t.app_user_id = ?
  `).get(target_token_id, app_user_id) as { instance_id: number; instance_url: string } | undefined
  if (!target) { res.status(404).json({ error: 'Token not found' }); return }

  deleteInstanceData(target.instance_id, target.instance_url)

  const isCurrentInstance = target.instance_id === session.token.instance_id
  if (isCurrentInstance) res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
  res.json({ ok: true, logged_out: isCurrentInstance })
})

export default router
