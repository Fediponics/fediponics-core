import * as Sentry from '@sentry/node'
import { Router, Request, Response } from 'express'
import db, { staffChecksFailingForLong, hasRecentStaffEvidence, isFirstAppUser, deleteSessionById, createSession, signOutToken, clearTokenProfile, downgradeToken, getSessionById, getOrCreateScannerConfig, anyUsersExist, getHomeSignupMode, createAppUser, upsertToken, getInstanceByUrl, insertInstance, updateInstanceCredentials, setInstanceActiveUsers, createPendingOauthState, consumePendingOauthState, sweepPendingOauth, setTokenColor, getScannerUserIntent, getScannerPreferredTokenId, getOnboardingConfig, clearPreferredTokenReferences, getAllInstanceUrls, isInstanceActivated, markInstanceActivated, listAbandonedInstances, readCredential, disconnectToken, isStoredToken, recordSignInStarted, recordSignInFailure, getSessionBrowserId, endBrowserSessions, endAllOwnedSessions, logSessionsEnded, listSignedInBrowsers, endOwnedBrowser, publicBrowserId, browserTokenIds, signOutTokenIfUnneeded } from './db/index.js'
import { setSessionCookie, clearSessionCookie, getCookie, getSessionIdFromRequest, setOauthStateCookie, markOauthStateCookieUsed, OAUTH_STATE_USED, oauthStateCookieName } from './session-cookie.js'
import { stopScanner, broadcastState, applyApprovalModeDefaults } from './scanner.js'
import { isPrivateHost, assertPublicHostname, SsrfBlockedError, instanceFetch, ALLOW_TEST_INSTANCES } from './ssrf.js'
import { MASTODON_TIMEOUT_MS, fetchActiveMonth } from './mastodon-instance.js'
import { tokenHasScope } from '../shared/scope.js'
import { getLockedDomain, getLockedDomainWithPort, normalizeDomain, canonicalInstanceUrl } from './instance-lock.js'
import { parseRolePermissions, hasStaffPermissions, hasAdministratorPermission } from './mastodon-roles.js'
import { checkAdministratorPermission, checkStaffRole } from './instance-admin-check.js'
import { isAppAdminOrOwner } from './auth-roles.js'
import { revokeMastodonToken } from './mastodon-revoke.js'
import { verifyCredentials } from './mastodon-verify-credentials.js'
import { READ_SCOPES, FULL_SCOPES } from './oauth-scopes.js'
import { createInstanceDeleter } from './instance-deletion.js'
import { nowUnix } from './db/time.js'
import { getTimelineScanChoice, timelineScanNeedsReports } from './db/timeline-scan.js'
import { getScannerEntitlements } from './entitlements-hooks.js'
import { detectInstanceSoftware, NON_MASTODON_SOFTWARE } from './instance-software.js'
import { isSafeReturnTo } from './return-to.js'

export interface AuthHooks {
  onLoginToken?: (state: string, token: string) => void | Promise<void>
  // A plain sign-in from the sign-in page completed (not a link or elevation).
  // `newUser` is true when this sign-in created the app user.
  // Best-effort: a failure is reported and doesn't block the sign-in.
  onSignedIn?: (appUserId: string, info: { newUser: boolean }) => void | Promise<void>
  validateSignup?: (state: string, usernameAtHost: string, instanceId: string) => boolean | Promise<boolean>
  // Must stay synchronous: called from inside a db.transaction() callback
  // (better-sqlite3 requirement) in deleteInstanceData below.
  onDeleteInstance?: (instanceId: string) => void
  // Post-commit counterpart to onDeleteInstance, for cleanup that can't run
  // inside that transaction — anything async, or that talks to an external
  // service. Best-effort: the data is already deleted by the time it runs, so
  // a failure here is reported, not surfaced as a failed deletion.
  onInstanceDeleted?: (instanceId: string) => void | Promise<void>
  // An existing user linked an instance nobody had signed in to before.
  // A deployment can set up per-instance state here; a failure aborts the sign-in.
  onNewInstanceLinked?: (instanceId: string) => void | Promise<void>
  // SaaS mode: any Mastodon instance may sign in. OSS default (false): the
  // app is locked to INSTANCE_DOMAIN and refuses logins until it's set.
  multiTenant?: boolean
  // SaaS: whether this user may act for the instance's operator, such as
  // deleting its data. When set, it replaces the Administrator check, and
  // the user must also still hold a staff role, checked live.
  actsForCustomer?: (instanceId: string, appUserId: string | null) => boolean
  // Mastodon says this token's user no longer holds a staff role there.
  // They are signed out either way; SaaS also takes the instance off their account.
  onStaffRoleLost?: (lost: StaffRoleLost) => void | Promise<void>
  // True refuses setting up a new instance on this host (SaaS: instance
  // denylists). An instance already set up is never refused.
  rejectInstance?: (hostname: string) => boolean
}

export interface StaffRoleLost { tokenId: string; appUserId: string | null; instanceId: string }

export { getSessionIdFromRequest }

// After a sign-out: ephemeral mode always erases the token (not revoked at
// Mastodon); Store mode erases it only if unused, else clears the profile.
// `keep`: tokens the asking device is still signed in with.
function settleSignedOutTokens(tokenIds: string[], keep: string[] = []): void {
  const instanceIds = new Set<string>()
  for (const tokenId of tokenIds.filter(id => !keep.includes(id))) {
    const instanceId = (db.prepare('SELECT instance_id FROM tokens WHERE id = ?').get(tokenId) as { instance_id: string } | undefined)?.instance_id
    if (instanceId == null) continue
    instanceIds.add(instanceId)
    if (getOrCreateScannerConfig(instanceId).ephemeral_token_mode) {
      signOutToken(tokenId, { reason: 'signed out in ephemeral token mode' })
      stopScanner(instanceId)
    } else if (!signOutTokenIfUnneeded(instanceId, tokenId, 'signed out')) {
      clearTokenProfile(tokenId)
    }
  }
  // Refreshes the Sign out tooltip on other devices.
  for (const instanceId of instanceIds) broadcastState(instanceId)
}

function scopeList(scope: string): string[] {
  return scope.split(/\s+/).filter(Boolean)
}

// The stored token if it grants more than `newScope` and verifies as `username`.
// Null when unverifiable: the new token just worked, and re-consent can restore scope.
async function strongerStoredToken(
  instanceUrl: string, username: string, stored: { id: string; access_token: string; scope: string | null } | undefined, newScope: string,
): Promise<string | null> {
  if (!stored?.scope) return null
  if (!scopeList(newScope).every(s => tokenHasScope(stored.scope, s))) return null
  if (scopeList(stored.scope).every(s => tokenHasScope(newScope, s))) return null
  const token = readCredential(stored.access_token, stored.id)
  if (!token) return null
  const check = await verifyCredentials(instanceUrl, token)
  if (check.result !== 'account' || check.account.username?.toLowerCase() !== username.toLowerCase()) return null
  return token
}

// Every token row of this person (Mastodon usernames ignore case, so all rows
// differing only in case). Best-effort: a failing hook is reported, not thrown.
async function notifyStaffRoleLost(
  onStaffRoleLost: NonNullable<AuthHooks['onStaffRoleLost']>, instanceId: string, username: string,
): Promise<void> {
  const previous = db.prepare('SELECT id, app_user_id FROM tokens WHERE instance_id = ? AND lower(username) = lower(?)')
    .all(instanceId, username) as { id: string; app_user_id: string | null }[]
  for (const row of previous) {
    try {
      await onStaffRoleLost({ tokenId: row.id, appUserId: row.app_user_id, instanceId })
    } catch (err) {
      console.error('[auth] onStaffRoleLost failed:', err)
      Sentry.captureException(err)
    }
  }
}

// Why a sign-in with no account here yet may not create one, or null when it may.
async function signupRefusal(
  hooks: AuthHooks, state: string, username: string, instance: { id: string; instance_url: string },
): Promise<'signup_closed' | 'invite_required' | null> {
  const mode = anyUsersExist() ? getHomeSignupMode() : 'open'
  if (mode === 'closed') return 'signup_closed'
  if (mode !== 'open') {
    const valid = (await hooks.validateSignup?.(state, `@${username}@${new URL(instance.instance_url).hostname}`, instance.id)) ?? false
    if (!valid) {
      if (!hooks.validateSignup) console.warn(`[auth] signup blocked: unrecognized signup_mode '${mode}' with no validateSignup hook`)
      return 'invite_required'
    }
  }
  return null
}

// Owner only for the very first person to ever sign in, else 'user'.
// isFirstAppUser (not just "no owner row") so that ownership going
// missing later never hands it to the next signup.
function assignFirstAppRole(appUserId: string): void {
  const ownerExists = db.prepare("SELECT 1 FROM app_user_roles WHERE role = 'owner'").get()
  const appRole = !ownerExists && isFirstAppUser(appUserId) ? 'owner' : 'user'
  db.prepare(
    'INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?) ON CONFLICT (app_user_id) DO NOTHING'
  ).run(appUserId, appRole)
}

// Whether a sign-in by an account a tool has chosen must go on to ask for
// write scopes: ones those tools need, or ones this person held before.
function needsAutoElevation({ instanceId, intent, grantedScope, prevScope, isScannerAccount, isOnboardingAccount, isTimelineScanAccount }: {
  instanceId: string
  intent: ReturnType<typeof getScannerUserIntent>
  grantedScope: string
  prevScope: string | null
  isScannerAccount: boolean
  isOnboardingAccount: boolean
  isTimelineScanAccount: boolean
}): boolean {
  const missingAdminWrite = isScannerAccount && intent.scanner_needs_admin_write && !tokenHasScope(grantedScope, 'admin:write')
  const missingWriteStatuses = isOnboardingAccount && intent.scanner_needs_write_statuses && !tokenHasScope(grantedScope, 'write:statuses')
  const missingWriteReports = isTimelineScanAccount && timelineScanNeedsReports(instanceId)
    && getScannerEntitlements(instanceId).timelineScanEnabled && !tokenHasScope(grantedScope, 'write:reports')
  // Also restore write scopes the user previously held, covering a
  // normal logout where the feature requiring write is no longer
  // flagged but intent was still to hold it. Not after /auth/downgrade:
  // it clears the row's scope (so prevScope is null) and every tool's
  // choice of them, so they reach here only if chosen again since.
  const prevHadAdminWrite = prevScope != null && tokenHasScope(prevScope, 'admin:write') && !tokenHasScope(grantedScope, 'admin:write')
  const prevHadWriteStatuses = prevScope != null && tokenHasScope(prevScope, 'write:statuses') && !tokenHasScope(grantedScope, 'write:statuses')
  return missingAdminWrite || missingWriteStatuses || missingWriteReports || prevHadAdminWrite || prevHadWriteStatuses
}

export function createAuthRouter(hooks: AuthHooks = {}): Router {
  const router = Router()
  
  const SERVER_PORT = process.env.PORT ?? '3100'
  const APP_URL = process.env.APP_URL
  const REDIRECT_URI = APP_URL ? `${APP_URL}/auth/callback` : `http://localhost:${SERVER_PORT}/auth/callback`
  const FRONTEND_URL = APP_URL ?? `http://localhost:${process.env.VITE_PORT ?? '5180'}`
  // The app registers with the union (FULL_SCOPES) so Mastodon allows
  // either subset without re-registration.
  const APP_REGISTER_SCOPES = FULL_SCOPES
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
  
  // Failures of browser navigations go back to the app with an error code:
  // a bare text page is a dead end in the installed app, which has no URL bar.
  function signInError(code: string): string {
    return `${FRONTEND_URL}/signin?error=${code}`
  }
  // `returnTo` must already have passed isSafeReturnTo.
  function returnWithError(returnTo: string, code: string): string {
    const url = new URL(returnTo, FRONTEND_URL)
    url.searchParams.set('auth_error', code)
    return `${FRONTEND_URL}${url.pathname}${url.search}${url.hash}`
  }

  // Compare scope strings as sets so reordering or whitespace doesn't trigger an
  // unnecessary re-registration of the OAuth app. Returns false when `a` is null
  // (post-migration state) so existing instances re-register once on next login.
  function scopesEqual(a: string | null, b: string): boolean {
    if (a == null) return false
    const norm = (s: string) => s.trim().split(/\s+/).sort().join(' ')
    return norm(a) === norm(b)
  }
  
  // The rejectInstance hook stops setting up a new instance only, so a
  // later list change can never lock out one already in use.
  function rejectsNewInstance(instanceUrl: string): boolean {
    if (!hooks.rejectInstance) return false
    const existing = getInstanceByUrl(instanceUrl)
    if (existing && isInstanceActivated(existing.id)) return false
    return hooks.rejectInstance(new URL(instanceUrl).hostname)
  }

  function fetchAndCacheActiveUsers(instanceId: string, instanceUrl: string): void {
    fetchActiveMonth(instanceUrl)
      .then(count => setInstanceActiveUsers(instanceId, count))
      .catch(err => console.error(`[auth] active_users fetch failed for ${instanceUrl}:`, err))
  }
  
  // Canonical form, so `host:443` or `host.` can't open a second instance
  // for a server that's already here.
  function normalizeInstanceUrl(raw: string): string | null {
    const url = canonicalInstanceUrl(raw)
    if (url == null) return null
    // The login form strips the http(s):// prefix before sending, so the
    // test instance URL arrives scheme-less and gets https:// forced on it.
    // Re-map it back to its ALLOW_TEST_INSTANCE value (which may be http://)
    // so that all subsequent checks and fetches use the correct scheme.
    const testMatch = ALLOW_TEST_INSTANCES.find((base) => url === base.replace(/^http:\/\//, 'https://'))
    if (testMatch) return testMatch
    return url
  }
  
  // Used by /auth/downgrade, /auth/credentials/* and other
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
  
  type OauthStart =
    | { ok: true; state: string; authUrl: string }
    | { ok: false; status: number; error: string; software?: string }

  // Shared by GET /auth/login and POST /auth/link: validates the instance,
  // registers the OAuth app if needed, and records a pending state.
  async function startOauthFlow(rawInstance: unknown, linkAppUserId: string | null): Promise<OauthStart> {
    if (typeof rawInstance !== 'string' || !rawInstance) {
      return { ok: false, status: 400, error: 'Missing instance parameter' }
    }

    // Single-instance mode with no INSTANCE_DOMAIN: refuse before any DNS/network
    // work. Sign-in stays disabled until the operator configures the domain.
    if (singleInstanceUnconfigured) {
      return { ok: false, status: 503, error: 'instance_not_configured' }
    }

    const instanceUrl = normalizeInstanceUrl(rawInstance)
    if (instanceUrl == null) return { ok: false, status: 400, error: 'Invalid instance URL' }
    const parsedUrl = new URL(instanceUrl)

    // Single-instance lock: only the configured host may sign in.
    if (INSTANCE_DOMAIN != null && parsedUrl.hostname !== INSTANCE_DOMAIN) {
      return { ok: false, status: 400, error: 'instance_not_allowed' }
    }

    // Before any DNS work or app registration with the host.
    if (rejectsNewInstance(instanceUrl)) {
      return { ok: false, status: 403, error: 'instance_blocked' }
    }

    const isTestInstance = ALLOW_TEST_INSTANCES.includes(instanceUrl)
    if (!isTestInstance) {
      if (parsedUrl.protocol !== 'https:') {
        return { ok: false, status: 400, error: 'Instance URL must use HTTPS' }
      }
      if (isPrivateHost(parsedUrl.hostname)) {
        return { ok: false, status: 400, error: 'Invalid instance URL' }
      }
      try {
        await assertPublicHostname(parsedUrl.hostname)
      } catch (err) {
        if (err instanceof SsrfBlockedError) return { ok: false, status: 400, error: 'Invalid instance URL' }
        throw err
      }
    }

    await sweepAbandonedInstances(instanceUrl)
    let instance = getInstanceByUrl(instanceUrl)

    // Single-instance invariant: never create a second instance. An
    // existing instance with a *different* host means the operator
    // changed INSTANCE_DOMAIN — refuse rather than accumulate a ghost
    // instance.
    if (!instance && INSTANCE_DOMAIN != null
        && getAllInstanceUrls().some(u => normalizeDomain(u) !== INSTANCE_DOMAIN)) {
      return { ok: false, status: 409, error: 'instance_already_configured' }
    }

    if (!instance || !instance.client_id || !scopesEqual(instance.registered_scope, APP_REGISTER_SCOPES)) {
      const regRes = await registerApp(instanceUrl)
  
      if (!regRes.ok) {
        // A missing endpoint means a non-Mastodon API (e.g. Misskey); other
        // failures may be transient, so keep the retryable error for those.
        const endpointMissing = regRes.status === 404 || regRes.status === 405
        const software = endpointMissing ? await detectInstanceSoftware(instanceUrl) : null
        if (software != null && software !== 'mastodon') {
          return { ok: false, status: 400, error: 'unsupported_platform', software }
        }
        return { ok: false, status: 502, error: `Failed to register app with ${instanceUrl}` }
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
    recordSignInStarted(instance.id)
    const state = createPendingOauthState(instance.id, READ_SCOPES, null, linkAppUserId)

    const authUrl =
      `${instanceUrl}/oauth/authorize` +
      `?client_id=${encodeURIComponent(instance.client_id ?? '')}` +
      `&scope=${encodeURIComponent(READ_SCOPES)}` +
      `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}` +
      `&response_type=code` +
      `&state=${state}`
    return { ok: true, state, authUrl }
  }

  // POST /auth/login { instance, invite? } — plain sign-in. Returns the
  // authorize URL for the client to navigate to. A POST behind the
  // X-Requested-With CSRF guard, not a GET: a GET could be started by any
  // cross-site page, pointed at an attacker-run Mastodon that approves
  // instantly, and would complete end to end in the victim's browser
  // (setting its own state cookie on the way) — signing the victim into the
  // attacker's account (login CSRF). Never links to a session the browser
  // may already hold; that's POST /auth/link.
  router.post('/login', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as { instance?: unknown; invite?: unknown }
      const started = await startOauthFlow(body.instance, null)
      if (!started.ok) { res.status(started.status).json({ error: started.error, software: started.software }); return }

      if (typeof body.invite === 'string' && body.invite) await hooks.onLoginToken?.(started.state, body.invite)

      setOauthStateCookie(req, res, started.state)
      res.json({ url: started.authUrl })
    } catch (err) {
      console.error('[auth] login error:', err)
      Sentry.captureException(err)
      if (!res.headersSent) res.status(500).json({ error: 'Internal server error' })
    }
  })

  // POST /auth/link { instance } — start a flow that attaches the resulting
  // Mastodon account to the current session's app user. A POST behind the
  // X-Requested-With CSRF guard, so only the signed-in user's own page can
  // start it; returns the authorize URL for the client to navigate to.
  router.post('/link', async (req: Request, res: Response) => {
    try {
      const session = await requireSession(req, res)
      if (!session) return
      const appUserId = session.token.app_user_id
      if (!appUserId) { res.status(400).json({ error: 'No app user associated with session' }); return }

      const started = await startOauthFlow((req.body as { instance?: unknown } | undefined)?.instance, appUserId)
      if (!started.ok) { res.status(started.status).json({ error: started.error, software: started.software }); return }

      setOauthStateCookie(req, res, started.state)
      res.json({ url: started.authUrl })
    } catch (err) {
      console.error('[auth] link error:', err)
      Sentry.captureException(err)
      if (!res.headersSent) res.status(500).json({ error: 'Internal server error' })
    }
  })

  function registerApp(instanceUrl: string) {
    return instanceFetch(`${instanceUrl}/api/v1/apps`, {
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
  }

  // Mastodon only grants scopes the app was registered with, so an instance
  // registered under an older scope list is re-registered before elevating.
  // Returns the client id to authorize with, or null if that failed.
  async function currentClientId(
    instance: { id: string; instance_url: string; client_id: string | null; registered_scope: string | null },
  ): Promise<string | null> {
    if (instance.client_id && scopesEqual(instance.registered_scope, APP_REGISTER_SCOPES)) return instance.client_id
    const regRes = await registerApp(instance.instance_url)
    if (!regRes.ok) return null
    const regData = (await regRes.json()) as { client_id: string; client_secret: string }
    updateInstanceCredentials(instance.id, regData.client_id, regData.client_secret, APP_REGISTER_SCOPES)
    return regData.client_id
  }

  // Starts a FULL_SCOPES flow bound to this browser; returns the authorize URL.
  function startElevation(
    req: Request, res: Response,
    instance: { id: string; instance_url: string; client_id: string | null },
    returnTo: string,
  ): string {
    sweepPendingOauth()
    const state = createPendingOauthState(instance.id, FULL_SCOPES, returnTo)
    setOauthStateCookie(req, res, state)
    return `${instance.instance_url}/oauth/authorize` +
      `?client_id=${encodeURIComponent(instance.client_id ?? '')}` +
      `&scope=${encodeURIComponent(FULL_SCOPES)}` +
      `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}` +
      `&response_type=code` +
      `&state=${state}`
  }

  // GET /auth/elevate?return_to=/path — upgrade current token to
  // FULL_SCOPES. Requires a session. On callback, upsertToken replaces
  // the token row's access_token + scope in place.
  // Refused cross-site: Mastodon re-approves matching scopes without a prompt,
  // so a foreign link could silently restore write access. 'none' = typed URL;
  // browsers without Sec-Fetch-Site are let through.
  router.get('/elevate', async (req: Request, res: Response) => {
    const site = req.headers['sec-fetch-site']
    if (site !== undefined && site !== 'same-origin' && site !== 'none') {
      res.redirect(signInError('elevate_cross_site'))
      return
    }
    const sessionId = getSessionIdFromRequest(req)
    const session = sessionId ? await getSessionById(sessionId) : null
    if (!session) { res.redirect(signInError('session_expired')); return }

    const rawReturn = typeof req.query.return_to === 'string' ? req.query.return_to : null
    const returnTo = isSafeReturnTo(rawReturn) ? rawReturn : '/'
    let clientId: string | null
    try {
      clientId = await currentClientId(session.instance)
    } catch (err) {
      console.error('[auth] elevate re-registration failed:', err)
      clientId = null
    }
    if (!clientId) { res.redirect(returnWithError(returnTo, 'instance_unreachable')); return }
    res.redirect(startElevation(req, res, { ...session.instance, client_id: clientId }, returnTo))
  })
  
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
    // Best-effort: local cleanup still runs if Mastodon is unreachable.
    const revoked = await revokeMastodonToken(session.instance, session.token.access_token)
    downgradeToken(session.token.id)
    if (getOrCreateScannerConfig(session.instance.id).ephemeral_token_mode) {
      stopScanner(session.instance.id)
    }
    clearSessionCookie(req, res)
    // revoked=false: local cleanup succeeded but Mastodon may silently
    // reuse the prior grant next login — UI shows this as a soft warning.
    res.json({ ok: true, revoked })
  })
  
  // GET /auth/callback?code=...&state=...
  router.get('/callback', async (req: Request, res: Response) => {
    // Set as the flow gets that far, so an error it throws is recorded and cleaned up too.
    let recordFailure: ((failCode: string) => void) | null = null
    let revokeUnusedGrant: (() => void) | null = null
    try {
    const { code, state, error: oauthError } = req.query as { code?: string; state?: string; error?: string }

    // The state must have been issued to THIS browser (see
    // setOauthStateCookie). Checked before consuming, so a forged link
    // can't burn a legitimate user's in-flight state either. A missing
    // cookie is also what a flow that finished in another browser looks like.
    const stateCookie = state ? getCookie(req, oauthStateCookieName(state)) : null
    // A reload of a finished flow: its outcome was already shown.
    if (stateCookie === OAUTH_STATE_USED) {
      const currentSessionId = getSessionIdFromRequest(req)
      const signedIn = currentSessionId != null && await getSessionById(currentSessionId) != null
      console.log(`[auth] callback loaded again after it finished (signed in: ${signedIn ? 'yes' : 'no'})`)
      res.redirect(signedIn ? `${FRONTEND_URL}/` : `${FRONTEND_URL}/signin`)
      return
    }
    if (!state || stateCookie == null) {
      console.log(`[auth] callback refused: ${state ? 'no state cookie in this browser' : 'no state'}`)
      res.redirect(signInError('oauth_state_invalid'))
      return
    }
    markOauthStateCookieUsed(req, res, state)
    const pending = consumePendingOauthState(state)
    if (!pending) {
      console.log('[auth] callback refused: state expired or already used')
      res.redirect(signInError('oauth_state_invalid'))
      return
    }
    // An elevation's failure returns to the page it started from.
    const failTo = (failCode: string) => isSafeReturnTo(pending.return_to)
      ? returnWithError(pending.return_to, failCode)
      : signInError(failCode)
    // Recorded on the instance so the operator can see why sign-ins stop short.
    // Not for an elevation: that's someone signed in already, asking for more.
    const record = (failCode: string) => {
      if (pending.return_to == null) recordSignInFailure(pending.instance_id, failCode)
    }
    recordFailure = record
    const fail = (failCode: string, location = failTo(failCode)) => {
      record(failCode)
      res.redirect(location)
    }
    // Mastodon sends error=access_denied, and no code, when the user taps Deny.
    if (!code) {
      fail(oauthError === 'access_denied' ? 'oauth_cancelled' : 'oauth_failed')
      return
    }
    const instanceRow = db.prepare('SELECT instance_url FROM instances WHERE id = ?').get(pending.instance_id) as { instance_url: string } | undefined
    const instance = instanceRow ? getInstanceByUrl(instanceRow.instance_url) : undefined
    if (!instance) {
      fail('oauth_failed')
      return
    }
    // Blocked after this flow started.
    if (rejectsNewInstance(instance.instance_url)) {
      fail('instance_blocked')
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
      fail('oauth_failed')
      return
    }

    const tokenData = (await tokenRes.json()) as {
      access_token: string
      token_type: string
      scope: string
    }
    // A refusal from here on leaves a grant at Mastodon nothing will use, so
    // it's revoked (best-effort, never awaited), unless it's one stored here.
    const revokeUnused = () => {
      if (!isStoredToken(instance.id, tokenData.access_token)) void revokeMastodonToken(instance, tokenData.access_token)
    }
    // Someone linking or elevating is signed in already, and Mastodon hands the
    // same token to a sign-in of theirs in another tab, which may not have stored it yet.
    if (pending.return_to == null && pending.link_app_user_id == null) revokeUnusedGrant = revokeUnused
    const refuse = (failCode: string, location = failTo(failCode)) => {
      revokeUnused()
      fail(failCode, location)
    }

    // Verify credentials before writing anything to the DB
    const verifyRes = await instanceFetch(`${instance.instance_url}/api/v1/accounts/verify_credentials`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
    })
    if (!verifyRes.ok) {
      refuse('oauth_failed')
      return
    }
  
    const account = await verifyRes.json() as { username?: string; display_name?: string; role?: { name?: string; permissions?: unknown } }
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
      // Not revoked: see revokeUnusedGrant.
      fail('elevation_account_mismatch', `${FRONTEND_URL}/signin?error=elevation_account_mismatch`)
      return
    }
  
    const perms = parseRolePermissions(account)
    const hasAdminRead = tokenHasScope(tokenData.scope, 'admin:read')
    if (!hasAdminRead || !hasStaffPermissions(perms)) {
      // Servers with a Mastodon-compatible client API (Pleroma, GoToSocial,
      // Sharkey...) get this far. Unsupported means known non-Mastodon
      // software, or anything else with no role; Mastodon 4+ forks have
      // roles, so their non-staff users still get not_staff.
      const software = await detectInstanceSoftware(instance.instance_url)
      if (software != null && software !== 'mastodon' && (account.role == null || NON_MASTODON_SOFTWARE.has(software))) {
        refuse('unsupported_platform', `${FRONTEND_URL}/signin?error=unsupported_platform&software=${encodeURIComponent(software)}`)
        return
      }
      // Someone who was staff here before and isn't now loses the instance.
      if (hasAdminRead && hooks.onStaffRoleLost && username.length > 0) {
        await notifyStaffRoleLost(hooks.onStaffRoleLost, instance.id, username)
      }
      const failCode = hasAdminRead ? 'not_staff' : 'insufficient_permissions'
      refuse(failCode, `${FRONTEND_URL}/signin?error=${failCode}`)
      return
    }

    const blocked = db.prepare('SELECT 1 FROM blocked_app_users WHERE username = ? AND instance_url = ?').get(username, instance.instance_url)
    if (blocked) {
      refuse('blocked', `${FRONTEND_URL}/signin?error=blocked`)
      return
    }
  
    // Resolve app_user_id early to check for an existing role. Also read
    // scope so auto-elevate below can restore write access the stored
    // token already had (downgradeToken clears scope specifically to
    // block this).
    // Any case: Mastodon usernames are unique regardless of case (as upsertToken matches).
    const existingTokenEarly = db.prepare('SELECT id, app_user_id, access_token, scope FROM tokens WHERE instance_id = ? AND lower(username) = lower(?) ORDER BY created_at LIMIT 1')
      .get(instance.id, username) as { id: string; app_user_id: string | null; access_token: string; scope: string | null } | undefined

    // Link only on an explicit POST /auth/link, and only while the app user
    // that asked for it still holds this browser's session. Any other flow
    // is a plain sign-in that ignores whatever session the browser has — a
    // cross-site page can start GET /auth/login in a victim's browser
    // against an instance the attacker runs, so "has a session" is no
    // evidence the user meant to attach this account.
    const linking = pending.link_app_user_id != null
      && currentSession?.token.app_user_id === pending.link_app_user_id
    if (pending.link_app_user_id != null && !linking) {
      // Not revoked: see revokeUnusedGrant.
      fail('link_session_changed', `${FRONTEND_URL}/signin?error=link_session_changed`)
      return
    }
    const earlyAppUserId = linking
      ? pending.link_app_user_id
      : existingTokenEarly?.app_user_id ?? null

    // Signup mode only applies with no existing role and no link — linking
    // means the user is already in the app, just adding an instance.
    const existingRole = earlyAppUserId
      ? db.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(earlyAppUserId) as { role: string } | undefined
      : undefined
    if (!existingRole && !linking) {
      const refusal = await signupRefusal(hooks, state, username, instance)
      if (refusal) {
        refuse(refusal, `${FRONTEND_URL}/signin?error=${refusal}`)
        return
      }
    }
  
    // Before any hook reads this instance's state for the first time.
    const firstSignIn = !isInstanceActivated(instance.id)
    if (firstSignIn && linking) await hooks.onNewInstanceLinked?.(instance.id)

    // Inherit app_user_id from the session or an existing token, else
    // create a new identity.
    const appUserId = earlyAppUserId ?? await createAppUser()

    // From the bitmask; role names are free text.
    const isInstanceAdmin = hasAdministratorPermission(perms)

    // A plain sign-in gets READ_SCOPES: keep a stronger stored token so the scanner
    // keeps write access, and revoke the new one. Not in ephemeral mode.
    const intent = getScannerUserIntent(instance.id)
    const keptToken = pending.return_to == null && !intent.ephemeral_token_mode
      ? await strongerStoredToken(instance.instance_url, username, existingTokenEarly, tokenData.scope)
      : null
    const grantedScope = keptToken != null ? existingTokenEarly!.scope! : tokenData.scope
    // Best-effort and never throws, so the redirect doesn't wait on it.
    if (keptToken != null && keptToken !== tokenData.access_token) {
      void revokeMastodonToken(instance, tokenData.access_token)
    }

    const tokenId = await upsertToken(
      instance.id, username, keptToken ?? tokenData.access_token, tokenData.token_type, grantedScope,
      account.display_name ?? null, account.role?.name ?? null, appUserId, isInstanceAdmin
    )

    // Tools keep their chosen token through sign-out, and upsertToken refilled
    // this person's row, so any tool that chose them resumes now. Auto-elevate
    // (below) only for scopes the tools that chose them need.
    const isScannerAccount = getScannerPreferredTokenId(instance.id) === tokenId
    const isOnboardingAccount = (await getOnboardingConfig(instance.id)).preferred_token_id === tokenId
    const isTimelineScanAccount = getTimelineScanChoice(instance.id) === tokenId

    const instStats = db.prepare('SELECT active_users FROM instances WHERE id = ?').get(instance.id) as { active_users: number | null } | undefined
    if (instStats?.active_users == null) {
      fetchAndCacheActiveUsers(instance.id, instance.instance_url)
    }
  
    if (!existingRole) assignFirstAppRole(appUserId)
  
    if (firstSignIn && markInstanceActivated(instance.id, { linked: linking })) {
      // Awaited (it never throws) so the settings page can't load, and save, before it lands.
      await applyApprovalModeDefaults(instance.id, instance.instance_url, keptToken ?? tokenData.access_token)
    }

    // Joins this browser's group if it's the same person's.
    const sameUser = currentSession != null && currentSessionId != null && currentSession.token.app_user_id === appUserId
    const sessionId = await createSession(tokenId, sameUser ? await getSessionBrowserId(currentSessionId) : null)
    broadcastState(instance.id)

    // Re-consent on the same token: rotate out the old session so a
    // captured pre-elevation cookie can't inherit the newly-granted
    // scope. Done AFTER creating the new session so a failure above
    // leaves the old one intact.
    if (currentSession != null && currentSession.token.id === tokenId && currentSessionId) {
      await deleteSessionById(currentSessionId, 'replaced by a new sign-in', `token ${tokenId}`)
    }

    setSessionCookie(req, res, sessionId)
    // return_to is only set by an elevation, which re-consents an existing sign-in.
    if (!linking && pending.return_to == null) {
      try {
        await hooks.onSignedIn?.(appUserId, { newUser: earlyAppUserId == null })
      } catch (err) {
        Sentry.captureException(err)
      }
    }
    const dest = isSafeReturnTo(pending.return_to) ? pending.return_to : '/'
  
    // Auto-elevate is suppressed in ephemeral mode: the scanner holds no
    // long-lived credential by design, so widening the session's scope
    // would contradict why ephemeral mode is on.
    if (pending.return_to == null && (isScannerAccount || isOnboardingAccount || isTimelineScanAccount) && !intent.ephemeral_token_mode
        && needsAutoElevation({
          instanceId: instance.id, intent, grantedScope, prevScope: existingTokenEarly?.scope ?? null,
          isScannerAccount, isOnboardingAccount, isTimelineScanAccount,
        })) {
      // Not via /auth/elevate: this navigation is cross-site, which it refuses.
      res.redirect(startElevation(req, res, instance, dest))
      return
    }
  
    res.redirect(`${FRONTEND_URL}${dest}`)
    } catch (err) {
      console.error('[auth] callback error:', err)
      Sentry.captureException(err)
      if (!res.headersSent) {
        try {
          revokeUnusedGrant?.()
          recordFailure?.('oauth_failed')
        } catch (cleanupErr) {
          Sentry.captureException(cleanupErr)
        }
        res.redirect(signInError('oauth_failed'))
      }
    }
  })
  
  // POST /auth/logout { everywhere? } — signs out this browser, or every one.
  router.post('/logout', async (req: Request, res: Response) => {
    const sessionId = getSessionIdFromRequest(req)
    if (sessionId) {
      const session = await getSessionById(sessionId)
      if (session) {
        const subject = `token ${session.token.id}`
        const ended = (req.body as { everywhere?: unknown } | undefined)?.everywhere === true
          ? await endAllOwnedSessions({ app_user_id: session.token.app_user_id, token_id: session.token.id }, subject)
          : await endBrowserSessions((await getSessionBrowserId(sessionId)) ?? '', 'signed out', subject)
        settleSignedOutTokens(ended.tokenIds)
      }
    }
    clearSessionCookie(req, res)
    res.json({ ok: true })
  })
  
  // GET /auth/browsers — where this person is signed in. Under /auth so no
  // /api gate a deployment adds blocks signing out a lost device.
  router.get('/browsers', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
    if (!session) return
    const owner = { app_user_id: session.token.app_user_id, token_id: session.token.id }
    const browsers = await listSignedInBrowsers(owner, getSessionIdFromRequest(req) ?? '')
    const ephemeralInstances = [...new Set(browsers.flatMap(b => b.instances))].filter(url => {
      const instance = getInstanceByUrl(url)
      return instance != null && getOrCreateScannerConfig(instance.id).ephemeral_token_mode
    })
    res.json({ browsers, ephemeral_instances: ephemeralInstances })
  })

  // DELETE /auth/browsers/:id — signs out another browser (this one uses /auth/logout).
  router.delete('/browsers/:id', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
    if (!session) return
    const owner = { app_user_id: session.token.app_user_id, token_id: session.token.id }
    const id = req.params.id as string
    const currentBrowser = await getSessionBrowserId(getSessionIdFromRequest(req) ?? '')
    if (currentBrowser != null && publicBrowserId(currentBrowser) === id) { res.status(400).json({ error: 'Use Sign out for this device' }); return }
    const ended = await endOwnedBrowser(owner, id, `token ${session.token.id}`)
    if (ended.count === 0) { res.status(404).json({ error: 'Not signed in there' }); return }
    settleSignedOutTokens(ended.tokenIds, currentBrowser == null ? [session.token.id] : await browserTokenIds(currentBrowser))
    res.json({ ok: true })
  })

  // DELETE /auth/credentials/user — delete only this user's token, sessions, and app role
  router.delete('/credentials/user', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
    if (!session) return
    const { id: token_id, app_user_id } = session.token
    const ended = db.transaction(() => {
      // Their row goes, so no tool can stay bound to them.
      clearPreferredTokenReferences(token_id)
      const { changes } = db.prepare('DELETE FROM sessions WHERE token_id = ?').run(token_id)
      db.prepare('DELETE FROM tokens WHERE id = ?').run(token_id)
      // Clean up the role only if this was the last token for this app user (signed-out rows count)
      if (app_user_id) {
        const remaining = (db.prepare('SELECT COUNT(*) as cnt FROM tokens WHERE app_user_id = ?').get(app_user_id) as { cnt: number }).cnt
        if (remaining === 0) db.prepare('DELETE FROM app_user_roles WHERE app_user_id = ?').run(app_user_id)
      }
      return changes
    })()
    logSessionsEnded('own data deleted', ended, `token ${token_id}`)

    clearSessionCookie(req, res)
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
  
    disconnectToken(target_token_id)
  
    const isCurrentToken = target_token_id === session.token.id
    if (isCurrentToken) clearSessionCookie(req, res)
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
  
  const { deleteInstanceData, afterInstanceDeleted } = createInstanceDeleter(hooks)

  // Instances registered by an OAuth start nobody finished. Throttled, since
  // it runs on every start; one still referenced by feature data fails its
  // FK check and is left alone.
  const ABANDONED_INSTANCE_AGE_SECONDS = 24 * 60 * 60
  const ABANDONED_SWEEP_INTERVAL_MS = 10 * 60 * 1000
  let lastAbandonedSweepAt = 0
  // Skips `keepUrl`, the instance the calling flow is about to use.
  async function sweepAbandonedInstances(keepUrl: string): Promise<void> {
    if (Date.now() - lastAbandonedSweepAt < ABANDONED_SWEEP_INTERVAL_MS) return
    lastAbandonedSweepAt = Date.now()
    for (const inst of listAbandonedInstances(nowUnix() - ABANDONED_INSTANCE_AGE_SECONDS, 50)) {
      if (inst.instance_url === keepUrl) continue
      try {
        deleteInstanceData(inst.id, inst.instance_url, false)
      } catch {
        continue
      }
      await afterInstanceDeleted(inst.id)
    }
  }

  // App owners and admins may delete any instance they're linked to. In SaaS
  // mode the instance is the customer's, so its Mastodon administrators may
  // too: checked live. A staff role confirmed in the last 30 days stands in only
  // when the stored token can't be read (erased or undecryptable) or the
  // scheduled staff checks have been failing for a long streak, so a shut-down
  // server's data can still be deleted. A single failed check, which the caller
  // can cause, is not enough.
  async function mayDeleteInstance(
    appUserId: string | null,
    token: { id: string; instance_id: string; instance_url: string; access_token: string | null; is_instance_admin: number | null },
  ): Promise<'allowed' | 'forbidden' | 'needs_authority' | 'sign_in_again' | 'try_again'> {
    if (isAppAdminOrOwner(appUserId)) return 'allowed'
    if (!multiTenant) return 'forbidden'
    if (hooks.actsForCustomer) {
      if (!hooks.actsForCustomer(token.instance_id, appUserId)) return 'needs_authority'
      // When Mastodon can't be asked, a recent confirmation decides; older evidence means proving it again.
      const recentlyStaff = hasRecentStaffEvidence(token.id)
      if (!token.access_token) return recentlyStaff ? 'allowed' : 'sign_in_again'
      const staff = await checkStaffRole(token.instance_url, token.access_token)
      if (staff === 'token_rejected') return 'sign_in_again'
      if (staff === 'unknown') return recentlyStaff && staffChecksFailingForLong(token.id) ? 'allowed' : 'try_again'
      if (staff === 'not_staff') {
        // Best-effort, as at sign-in: they are refused either way.
        try {
          await hooks.onStaffRoleLost?.({ tokenId: token.id, appUserId, instanceId: token.instance_id })
        } catch (err) {
          console.error('[auth] onStaffRoleLost failed:', err)
          Sentry.captureException(err)
        }
        return 'forbidden'
      }
      return 'allowed'
    }
    const storedAnswer = token.is_instance_admin === 1 ? 'allowed' : 'forbidden'
    // Unreadable, or erased after a lapse: nothing to check with, so the role
    // recorded at sign-in decides. Signing in again may be impossible if the
    // server has shut down, and deleting must still be possible.
    if (!token.access_token) return storedAnswer
    const live = await checkAdministratorPermission(token.instance_url, token.access_token)
    if (live === 'token_rejected') return 'sign_in_again'
    if (live === 'unknown') return staffChecksFailingForLong(token.id) ? storedAnswer : 'try_again'
    return live === 'admin' ? 'allowed' : 'forbidden'
  }
  const DELETE_INSTANCE_FORBIDDEN = !multiTenant
    ? 'Only admins and owners can perform this action'
    : hooks.actsForCustomer
      ? 'You no longer hold a staff role on this Mastodon instance.'
      : 'Only an administrator of this Mastodon instance can perform this action'
  const DELETE_INSTANCE_NEEDS_AUTHORITY =
    'Confirm in Settings that you can accept the Terms for this instance before you delete its data.'
  // A revoked token can't show the user is still an administrator, and the
  // stored answer isn't trusted on its own, so they prove it by signing in.
  const DELETE_INSTANCE_SIGN_IN_AGAIN =
    'Fediponics no longer has access to this Mastodon instance, so we could not confirm you are an administrator. Sign in again, then delete the instance.'
  const DELETE_INSTANCE_TRY_AGAIN =
    'Could not confirm your role with your Mastodon instance. Please try again later. If the server has shut down, contact us and we will delete the data.'
  function refuseInstanceDeletion(res: Response, verdict: 'forbidden' | 'needs_authority' | 'sign_in_again' | 'try_again'): void {
    if (verdict === 'try_again') { res.status(503).json({ error: DELETE_INSTANCE_TRY_AGAIN }); return }
    if (verdict === 'needs_authority') { res.status(403).json({ error: DELETE_INSTANCE_NEEDS_AUTHORITY, code: 'authority_required' }); return }
    res.status(403).json({ error: verdict === 'sign_in_again' ? DELETE_INSTANCE_SIGN_IN_AGAIN : DELETE_INSTANCE_FORBIDDEN })
  }
  // DELETE /auth/credentials/instance — delete all data for the current session's Mastodon instance
  router.delete('/credentials/instance', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
    if (!session) return
    const allowed = await mayDeleteInstance(session.token.app_user_id, {
      id: session.token.id,
      instance_id: session.token.instance_id,
      instance_url: session.instance.instance_url,
      access_token: session.token.access_token,
      is_instance_admin: session.token.is_instance_admin,
    })
    if (allowed !== 'allowed') {
      refuseInstanceDeletion(res, allowed)
      return
    }
  
    deleteInstanceData(session.token.instance_id, session.instance.instance_url)
    await afterInstanceDeleted(session.token.instance_id)
    clearSessionCookie(req, res)
    res.json({ ok: true })
  })
  
  // DELETE /auth/credentials/instance/:token_id — delete all data for a linked instance by token_id
  router.delete('/credentials/instance/:token_id', async (req: Request, res: Response) => {
    const session = await requireSession(req, res)
    if (!session) return
    const { app_user_id } = session.token

    const target_token_id = req.params.token_id as string
    if (!target_token_id) { res.status(400).json({ error: 'Invalid token id' }); return }

    // The role checked is the one this user holds on the target instance.
    const target = db.prepare(`
      SELECT t.instance_id, i.instance_url, t.access_token, t.is_instance_admin FROM tokens t
      JOIN instances i ON i.id = t.instance_id
      WHERE t.id = ? AND t.app_user_id = ?
    `).get(target_token_id, app_user_id) as { instance_id: string; instance_url: string; access_token: string; is_instance_admin: number | null } | undefined
    if (!target) {
      if (isAppAdminOrOwner(app_user_id)) res.status(404).json({ error: 'Token not found' })
      else res.status(403).json({ error: DELETE_INSTANCE_FORBIDDEN })
      return
    }
    const allowed = await mayDeleteInstance(app_user_id, { ...target, id: target_token_id, access_token: readCredential(target.access_token, target_token_id) })
    if (allowed !== 'allowed') {
      refuseInstanceDeletion(res, allowed)
      return
    }
  
    deleteInstanceData(target.instance_id, target.instance_url)
    await afterInstanceDeleted(target.instance_id)

    const isCurrentInstance = target.instance_id === session.token.instance_id
    if (isCurrentInstance) clearSessionCookie(req, res)
    res.json({ ok: true, logged_out: isCurrentInstance })
  })
  
    return router
}
