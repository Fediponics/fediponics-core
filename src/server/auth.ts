import * as Sentry from '@sentry/node'
import { Router, Request, Response } from 'express'
import db, { createSession, deleteToken, downgradeToken, getSessionById, getOrCreateScannerConfig, anyUsersExist, getHomeSignupMode, createAppUser, upsertToken, getInstanceByUrl, insertInstance, updateInstanceCredentials, clearInstanceCredentials, setInstanceActiveUsers, createPendingOauthState, consumePendingOauthState, sweepPendingOauth, setTokenColor, getScannerUserIntent, getScannerPreferredTokenId, setScannerPreferredToken, getAllInstanceUrls, isTokenInUseByAnyFeature } from './db/index.js'
import { setSessionCookie } from './session-cookie.js'
import { stopScanner } from './scanner.js'
import { isPrivateHost, assertPublicHostname, SsrfBlockedError, instanceFetch, ALLOW_TEST_INSTANCES } from './ssrf.js'
import { tokenHasScope } from '../shared/scope.js'
import { getLockedDomain, getLockedDomainWithPort, normalizeDomain } from './instance-lock.js'

export interface AuthHooks {
  onLoginToken?: (state: string, token: string) => void | Promise<void>
  validateSignup?: (state: string, usernameAtHost: string) => boolean | Promise<boolean>
  // Must stay synchronous: called from inside a db.transaction() callback
  // (better-sqlite3 requirement) in deleteInstanceData below.
  onDeleteInstance?: (instanceId: string) => void
  // Post-commit counterpart to onDeleteInstance, for cleanup that can't run
  // inside that transaction — anything async, or that talks to an external
  // service. Best-effort: the data is already deleted by the time it runs, so
  // a failure here is reported, not surfaced as a failed deletion.
  onInstanceDeleted?: (instanceId: string) => void | Promise<void>
  // SaaS mode: any Mastodon instance may sign in. OSS default (false): the
  // app is locked to INSTANCE_DOMAIN and refuses logins until it's set.
  multiTenant?: boolean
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

export function createAuthRouter(hooks: AuthHooks = {}): Router {
  const router = Router()
  
  const SERVER_PORT = process.env.PORT ?? '3000'
  const APP_URL = process.env.APP_URL
  const REDIRECT_URI = APP_URL ? `${APP_URL}/auth/callback` : `http://localhost:${SERVER_PORT}/auth/callback`
  const FRONTEND_URL = APP_URL ?? `http://localhost:${process.env.VITE_PORT ?? '5173'}`
  // New signups get READ_SCOPES only; write needs an explicit /auth/elevate.
  // The app registers with the union (FULL_SCOPES) so Mastodon allows
  // either subset without re-registration.
  const READ_SCOPES = 'read admin:read'
  const FULL_SCOPES = 'read write:statuses admin:read admin:write'
  const APP_REGISTER_SCOPES = FULL_SCOPES
  const MASTODON_TIMEOUT_MS = 10_000
  const APP_NAME = 'Fediponics'

  // Single-instance lock (OSS). Disabled in SaaS mode. Otherwise only
  // INSTANCE_DOMAIN's host may log in (normalized to a bare hostname, so
  // a full URL or scheme-less domain both work in the env var).
  const multiTenant = hooks.multiTenant ?? false
  const INSTANCE_DOMAIN = getLockedDomain(multiTenant)
  // Usually identical to INSTANCE_DOMAIN — differs only when INSTANCE_DOMAIN
  // has an explicit port (never true for a real deployment), e.g. a local
  // e2e mock Mastodon server. See getLockedDomainWithPort.
  const INSTANCE_LOGIN_TARGET = getLockedDomainWithPort(multiTenant)
  // No domain configured in single-instance mode: refuse all logins.
  const singleInstanceUnconfigured = !multiTenant && INSTANCE_DOMAIN == null
  if (singleInstanceUnconfigured) {
    console.warn('[auth] INSTANCE_DOMAIN is not set — sign-in is disabled until it is configured.')
  }
  
  // A safe return_to is a same-origin path: single leading `/`, no scheme,
  // no authority. Backslashes are rejected too (URL parsers normalize
  // `/\evil.com` to `//evil.com`, cross-origin), as are control
  // chars/whitespace some browsers strip before parsing.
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
  
  function fetchAndCacheActiveUsers(instanceId: string, instanceUrl: string): void {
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
    // Test for the scheme itself, not a bare "http" prefix — a host such as
    // http2.example.com starts with "http" yet still needs https:// prepended.
    if (!/^https?:\/\//.test(url)) url = `https://${url}`
    url = url.replace(/\/$/, '')
    // The login form strips the http(s):// prefix before sending, so the
    // test instance URL arrives scheme-less and gets https:// forced on it.
    // Re-map it back to its ALLOW_TEST_INSTANCE value (which may be http://)
    // so that all subsequent checks and fetches use the correct scheme.
    const testMatch = ALLOW_TEST_INSTANCES.find((base) => url === base.replace(/^http:\/\//, 'https://'))
    if (testMatch) return testMatch
    return url
  }
  
  // Used by /auth/elevate, /auth/downgrade, /auth/credentials/* and other
  // session-gated routes. Declared above its callers so readers scanning
  // top-down don't hit a forward reference.
  async function requireSession(req: Request, res: Response) {
    const sessionId = getSessionIdFromRequest(req)
    if (!sessionId) { res.status(401).json({ error: 'Not authenticated' }); return null }
    const session = await getSessionById(sessionId)
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return null }
    return session
  }
  
  // GET /auth/signup-mode?instance=...
  router.get('/signup-mode', (_req: Request, res: Response) => {
    res.json({
      mode: anyUsersExist() ? getHomeSignupMode() : 'open',
      // null in multi-tenant mode (free instance entry) OR single-instance mode
      // that hasn't been configured yet. instance_domain_required distinguishes
      // the two for the login UI: required + null => show a misconfig notice.
      instance_domain: INSTANCE_DOMAIN,
      // What the client should submit to /auth/login — see INSTANCE_LOGIN_TARGET above.
      instance_login_target: INSTANCE_LOGIN_TARGET,
      instance_domain_required: !multiTenant,
    })
  })
  
  // GET /auth/login?instance=mastodon.social[&invite=TOKEN]
  router.get('/login', async (req: Request, res: Response) => {
    try {
    const rawInstance = req.query.instance as string
    if (!rawInstance) {
      res.status(400).json({ error: 'Missing instance parameter' })
      return
    }

    // Single-instance mode with no INSTANCE_DOMAIN: refuse before any DNS/network
    // work. Sign-in stays disabled until the operator configures the domain.
    if (singleInstanceUnconfigured) {
      res.status(503).json({ error: 'instance_not_configured' })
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

    // Single-instance lock: only the configured host may sign in.
    if (INSTANCE_DOMAIN != null && parsedUrl.hostname !== INSTANCE_DOMAIN) {
      res.status(400).json({ error: 'instance_not_allowed' })
      return
    }

    const isTestInstance = ALLOW_TEST_INSTANCES.includes(instanceUrl)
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

    // Single-instance invariant: never create a second instance. An
    // existing instance with a *different* host means the operator
    // changed INSTANCE_DOMAIN — refuse rather than accumulate a ghost
    // instance.
    if (!instance && INSTANCE_DOMAIN != null
        && getAllInstanceUrls().some(u => normalizeDomain(u) !== INSTANCE_DOMAIN)) {
      res.status(409).json({ error: 'instance_already_configured' })
      return
    }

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
    if (inviteToken) await hooks.onLoginToken?.(state, inviteToken)
  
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
  
  // GET /auth/elevate?return_to=/path — upgrade current token to
  // FULL_SCOPES. Requires a session. On callback, upsertToken replaces
  // the token row's access_token + scope in place.
  router.get('/elevate', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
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
  
  // Best-effort revocation at Mastodon, used by downgrade so the next
  // login re-prompts for consent instead of silently reusing the prior
  // grant. Errors are logged and swallowed — local cleanup must still
  // proceed if Mastodon is unreachable. Body is form-encoded per RFC 7009
  // (Doorkeeper); JSON is non-spec and has been observed silently ignored.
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
  // locally. Revoking clears Mastodon's stored authorization for this
  // user, so a subsequent /auth/login or /auth/elevate re-prompts for
  // consent instead of being silently re-issued under the prior grant.
  //
  // Mirrors /auth/logout: only stop the instance scanner if ephemeral mode
  // is on, since otherwise the scanner is driven by a separate preferred token
  // and shouldn't be killed when one user downgrades their own session.
  router.post('/downgrade', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
    if (!session) return
    // client_id/secret must be set for a session to exist, but guard
    // anyway and skip revoke if missing — local cleanup still runs.
    let revoked = false
    if (session.instance.client_id && session.instance.client_secret) {
      revoked = await revokeMastodonToken(
        session.instance.instance_url,
        session.instance.client_id,
        session.instance.client_secret,
        session.token.access_token,
      )
    }
    downgradeToken(session.token.id)
    if (getOrCreateScannerConfig(session.instance.id).ephemeral_token_mode) {
      stopScanner(session.instance.id)
    }
    res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
    // revoked=false: local cleanup succeeded but Mastodon may silently
    // reuse the prior grant next login — UI shows this as a soft warning.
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
  
    // RFC 6749 §4.1.3 form-encoding, matching the revoke endpoint rather
    // than relying on Doorkeeper's non-spec JSON acceptance.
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
  
    // Resolve current session — needed for the signup check and app_user_id linking.
    const currentSessionId = getSessionIdFromRequest(req)
    const currentSession = await getSessionById(currentSessionId ?? '')
  
    // Elevation must complete as the SAME Mastodon user the session
    // belongs to, or a user logged into Mastodon as someone else could
    // silently swap identities and grant write scope to the wrong token.
    // Runs before the admin:read/role checks so a mismatch reports its
    // real reason. Skipped when the session's username predates that
    // column (legacy tokens).
    const sessionUsername = currentSession?.token.username
    if (pending.return_to != null && currentSession != null
        && sessionUsername != null && sessionUsername.length > 0
        && username.length > 0
        && currentSession.token.instance_id === instance.id
        && sessionUsername.toLowerCase() !== username.toLowerCase()) {
      res.redirect(`${FRONTEND_URL}/signin?error=elevation_account_mismatch`)
      return
    }
  
    if (!tokenHasScope(tokenData.scope, 'admin:read')) {
      res.redirect(`${FRONTEND_URL}/signin?error=insufficient_permissions`)
      return
    }
  
    let perms: bigint
    try { perms = BigInt(account.role?.permissions ?? '0') } catch { perms = 0n }
    if (perms === 0n) {
      res.redirect(`${FRONTEND_URL}/signin?error=not_staff`)
      return
    }
  
    const blocked = db.prepare('SELECT 1 FROM blocked_app_users WHERE username = ? AND instance_url = ?').get(username, instance.instance_url)
    if (blocked) {
      res.redirect(`${FRONTEND_URL}/signin?error=blocked`)
      return
    }
  
    // Resolve app_user_id early to check for an existing role. Also read
    // scope so auto-elevate below can restore write access the stored
    // token already had (downgradeToken clears scope specifically to
    // block this).
    const existingTokenEarly = db.prepare('SELECT app_user_id, scope FROM tokens WHERE instance_id = ? AND username = ?').get(instance.id, username) as { app_user_id: string | null; scope: string | null } | undefined
    const earlyAppUserId = currentSession?.token.app_user_id ?? existingTokenEarly?.app_user_id ?? null
  
    // Signup mode only applies with no existing role AND no session — a
    // session means the user is already in the app, just adding an instance.
    const existingRole = earlyAppUserId
      ? db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(earlyAppUserId) as { role: string } | undefined
      : undefined
    if (!existingRole && !currentSession) {
      const mode = anyUsersExist() ? getHomeSignupMode() : 'open'
      if (mode === 'closed') {
        res.redirect(`${FRONTEND_URL}/signin?error=signup_closed`)
        return
      }
      if (mode !== 'open' && mode !== 'closed') {
        const valid = (await hooks.validateSignup?.(state, `@${username}@${new URL(instance.instance_url).hostname}`)) ?? false
        if (!valid) {
          if (!hooks.validateSignup) console.warn(`[auth] signup blocked: unrecognized signup_mode '${mode}' with no validateSignup hook`)
          res.redirect(`${FRONTEND_URL}/signin?error=invite_required`)
          return
        }
      }
    }
  
    // Inherit app_user_id from the session or an existing token, else
    // create a new identity.
    const appUserId = earlyAppUserId ?? await createAppUser()

    // Backfill app_user_id on the session's token if it pre-dates this
    // feature, linking the instance the user was already logged into.
    if (currentSession != null && currentSession.token.app_user_id == null) {
      db.prepare('UPDATE tokens SET app_user_id = ? WHERE id = ?').run(appUserId, currentSession.token.id)
    }
  
    // Mastodon's Administrator permission is bit 0 of the role bitmask (see
    // https://docs.joinmastodon.org/entities/Role/). Recorded from the
    // bitmask rather than account.role.name, which instances can rename or
    // define freely and so can't be matched on. `perms` is already parsed
    // above to reject non-staff accounts.
    const isInstanceAdmin = (perms & 0x1n) !== 0n
    const tokenId = await upsertToken(
      instance.id, username, tokenData.access_token, tokenData.token_type, tokenData.scope,
      account.display_name ?? null, account.role?.name ?? null, appUserId, isInstanceAdmin
    )
  
    // Self-heal scanner state for the anointed user: (1) re-pin if the
    // previous token row was deleted (ephemeral logout/downgrade clears
    // preferred_token_id), (2) auto-elevate through /auth/elevate if the
    // scanner needs admin:write/write:statuses and this token lacks it
    // (skipped when the callback was itself an elevation, to avoid
    // looping). Both require a non-empty handle so an empty
    // scanner_user_handle can't match an empty username.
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
  
    // Assign app role: owner if none exists yet, else 'user'.
    if (!existingRole) {
      const ownerExists = db.prepare("SELECT 1 FROM app_user_roles WHERE role = 'owner'").get()
      const appRole = ownerExists ? 'user' : 'owner'
      db.prepare(
        'INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?) ON CONFLICT (app_user_id) DO NOTHING'
      ).run(appUserId, appRole)
    }
  
    // Create a browser session and set cookie
    const sessionId = await createSession(tokenId)

    // Re-consent on the same token: rotate out the old session so a
    // captured pre-elevation cookie can't inherit the newly-granted
    // scope. Done AFTER creating the new session so a failure above
    // leaves the old one intact.
    if (currentSession != null && currentSession.token.id === tokenId && currentSessionId) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(currentSessionId)
    }

    setSessionCookie(req, res, sessionId)
    const dest = isSafeReturnTo(pending.return_to) ? pending.return_to : '/'
  
    // Auto-elevate is suppressed in ephemeral mode: the scanner holds no
    // long-lived credential by design, so widening the session's scope
    // would contradict why ephemeral mode is on.
    if (pending.return_to == null && isAnointedUser && !intent.ephemeral_token_mode) {
      const missingAdminWrite = intent.scanner_needs_admin_write && !tokenHasScope(tokenData.scope, 'admin:write')
      const missingWriteStatuses = intent.scanner_needs_write_statuses && !tokenHasScope(tokenData.scope, 'write:statuses')
      // Also restore write scopes the user previously held, covering a
      // normal logout where the feature requiring write is no longer
      // flagged but intent was still to hold it. Doesn't apply after
      // /auth/downgrade, which deletes the token.
      const prevScope = existingTokenEarly?.scope ?? null
      const prevHadAdminWrite = prevScope != null && tokenHasScope(prevScope, 'admin:write') && !tokenHasScope(tokenData.scope, 'admin:write')
      const prevHadWriteStatuses = prevScope != null && tokenHasScope(prevScope, 'write:statuses') && !tokenHasScope(tokenData.scope, 'write:statuses')
      if (missingAdminWrite || missingWriteStatuses || prevHadAdminWrite || prevHadWriteStatuses) {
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
  
  // POST /auth/logout
  router.post('/logout', async (req: Request, res: Response) => {
    const sessionId = getSessionIdFromRequest(req)
    if (sessionId) {
      // Ephemeral mode: the token must not outlive the session, so it's
      // always deleted here regardless of what else might reference it
      // (unlike the Store-mode branch below) — that's the whole point of
      // the setting. Not revoked at Mastodon (unlike /auth/downgrade): the
      // contract is "no stored credential here," not "no grant at Mastodon."
      //
      // Store OAuth token mode keeps the token until nothing needs it —
      // isTokenInUseByAnyFeature covers explicit pins and the unpinned
      // "latest" fallback for any enabled feature.
      const session = await getSessionById(sessionId)
      if (session) {
        const ephemeral = getOrCreateScannerConfig(session.instance.id).ephemeral_token_mode
        if (ephemeral) {
          // enabled is forced off in ephemeral mode, so stopScanner is
          // just cleanup, not an interruption.
          deleteToken(session.token.id)
          stopScanner(session.instance.id)
        } else if (!isTokenInUseByAnyFeature(session.instance.id, session.token.id)) {
          // Not in use means the scanner (if running) uses a different
          // token, so no stopScanner here — that would kill a live scan.
          deleteToken(session.token.id)
        }
        // Sweep sessions for every instance under the same app user — the
        // cookie is being cleared, so they'd be unreachable otherwise.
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
  router.delete('/credentials/user', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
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
  router.delete('/credentials/token/:token_id', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
    if (!session) return
    const { app_user_id } = session.token
    if (!app_user_id) { res.status(400).json({ error: 'No app user associated with session' }); return }
  
    const target_token_id = req.params.token_id as string
    if (!target_token_id) { res.status(400).json({ error: 'Invalid token id' }); return }
  
    const target = db.prepare('SELECT id, instance_id FROM tokens WHERE id = ? AND app_user_id = ?').get(target_token_id, app_user_id) as { id: string; instance_id: string } | undefined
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
  router.patch('/credentials/token/:token_id/color', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
    if (!session) return
    const { app_user_id } = session.token
    if (!app_user_id) { res.status(400).json({ error: 'No app user associated with session' }); return }
  
    const target_token_id = req.params.token_id as string
    if (!target_token_id) { res.status(400).json({ error: 'Invalid token id' }); return }
  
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
  
    if (!(await setTokenColor(target_token_id, app_user_id, normalized))) {
      res.status(404).json({ error: 'Token not found' })
      return
    }
    res.json({ ok: true, color: normalized })
  })
  
  const deleteInstanceData = db.transaction((instance_id: string, instance_url: string) => {
    db.prepare('DELETE FROM sessions WHERE token_id IN (SELECT id FROM tokens WHERE instance_id = ?)').run(instance_id)
    db.prepare('DELETE FROM tokens WHERE instance_id = ?').run(instance_id)
    db.prepare('DELETE FROM bot_scanner_config WHERE instance_id = ?').run(instance_id)
    db.prepare('DELETE FROM blocked_app_users WHERE instance_url = ?').run(instance_url)
    db.prepare('DELETE FROM instance_settings WHERE instance_url = ?').run(instance_url)
    db.prepare('DELETE FROM webhook_deliveries WHERE instance_id = ?').run(instance_id)
    hooks.onDeleteInstance?.(instance_id)
    db.prepare('DELETE FROM pending_oauth_states WHERE instance_id = ?').run(instance_id)
    db.prepare('DELETE FROM instances WHERE id = ?').run(instance_id)
  })

  // Runs onInstanceDeleted once the deletion above has committed. Never
  // rethrows: the instance is already gone, so reporting a 500 here would
  // tell the caller their deletion failed when it didn't.
  //
  // Deliberately awaited before the response, despite possibly putting a
  // network call on a user-facing DELETE. Backgrounding the hook would mean a
  // crash or deploy in the gap silently skips its cleanup. A bounded wait on
  // an action the user explicitly confirmed is the better trade; hook
  // implementations should enforce their own timeouts.
  const afterInstanceDeleted = async (instance_id: string) => {
    try {
      await hooks.onInstanceDeleted?.(instance_id)
    } catch (err) {
      Sentry.captureException(err)
    }
  }

  // DELETE /auth/credentials/instance — delete all data for the current session's Mastodon instance
  router.delete('/credentials/instance', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
    if (!session) return
    const appRoleRow = session.token.app_user_id
      ? db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(session.token.app_user_id) as { role: string } | undefined
      : undefined
    if (appRoleRow?.role !== 'owner' && appRoleRow?.role !== 'admin') {
      res.status(403).json({ error: 'Only admins and owners can perform this action' })
      return
    }
  
    deleteInstanceData(session.token.instance_id, session.instance.instance_url)
    await afterInstanceDeleted(session.token.instance_id)
    res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
    res.json({ ok: true })
  })
  
  // DELETE /auth/credentials/instance/:token_id — delete all data for a linked instance by token_id (admin/owner only)
  router.delete('/credentials/instance/:token_id', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
    if (!session) return
    const { app_user_id } = session.token
    const appRoleRow = app_user_id
      ? db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(app_user_id) as { role: string } | undefined
      : undefined
    if (appRoleRow?.role !== 'owner' && appRoleRow?.role !== 'admin') {
      res.status(403).json({ error: 'Only admins and owners can perform this action' })
      return
    }
  
    const target_token_id = req.params.token_id as string
    if (!target_token_id) { res.status(400).json({ error: 'Invalid token id' }); return }
  
    const target = db.prepare(`
      SELECT t.instance_id, i.instance_url FROM tokens t
      JOIN instances i ON i.id = t.instance_id
      WHERE t.id = ? AND t.app_user_id = ?
    `).get(target_token_id, app_user_id) as { instance_id: string; instance_url: string } | undefined
    if (!target) { res.status(404).json({ error: 'Token not found' }); return }
  
    deleteInstanceData(target.instance_id, target.instance_url)
    await afterInstanceDeleted(target.instance_id)

    const isCurrentInstance = target.instance_id === session.token.instance_id
    if (isCurrentInstance) res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
    res.json({ ok: true, logged_out: isCurrentInstance })
  })
  
    return router
}
