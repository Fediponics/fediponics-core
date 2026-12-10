import { type ReactNode } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import Login from 'saas_else_core/pages/Login'
import ScannerPublicProfile from './pages/ScannerPublicProfile.tsx'
import BotScannerApiDocsPage from 'saas_else_core/pages/BotScannerApiDocs'
import { BOT_SCANNER_API_DOCS_PATH } from './components/BotScannerApiDocs.tsx'
import ScrollToTop from './components/ScrollToTop.tsx'
import UpdateAvailableBanner from './components/UpdateAvailableBanner.tsx'
import UpdateOnNavigate from './components/UpdateOnNavigate.tsx'
import AuthErrorBanner from './components/AuthErrorBanner.tsx'
import { useAuthState } from './lib/useAuthState.ts'
import { useVersionCheck } from './lib/useVersionCheck.ts'
import { AuthStatus } from './auth-types.ts'
import Dashboard from 'saas_else_core/pages/Dashboard'
import type { DashboardRenderProps } from './pages/Dashboard.tsx'

// Injection surface for the SaaS layer (mirrors DashboardExtension). With no
// props, App is a complete standalone OSS moderation app.
interface AppProps {
  // Side effect on every auth refresh (e.g. Sentry.setUser).
  onAuthChange?: (data: AuthStatus) => void
  // Extra <Route> elements inserted before /scanner and the catch-all
  // (e.g. marketing pages).
  extraRoutes?: ReactNode
  // Rendered inside the router, before <Routes> (e.g. analytics tracker).
  children?: ReactNode
  // What unauthenticated visitors see at "/". Defaults to the login form (OSS
  // deployments). SaaS overrides this with a marketing homepage; the login form
  // remains reachable at /signin.
  loggedOutHome?: ReactNode
  // Route the "Powered by Fediponics" link on public scanner pages points to.
  // Undefined in core (no About page exists there); SaaS passes "/about".
  aboutPath?: string
}

export default function App({ onAuthChange, extraRoutes, children, loggedOutHome, aboutPath }: AppProps = {}) {
  const { auth, checkAuth } = useAuthState(onAuthChange)
  const { updateAvailable, applyUpdate, autoApplyUpdate } = useVersionCheck()

  if (auth === null) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-gray-500">Loading...</div>
      </div>
    )
  }

  const homeRedirect = auth.instance_url ? `/${new URL(auth.instance_url).hostname}/bot_scanner` : '/'
  const dashboardProps: DashboardRenderProps = { auth, onLogout: () => void checkAuth(), onRefresh: () => void checkAuth() }

  return (
    <BrowserRouter>
      <ScrollToTop />
      {updateAvailable && <UpdateAvailableBanner onRefresh={applyUpdate} />}
      {updateAvailable && <UpdateOnNavigate onNavigate={autoApplyUpdate} />}
      {auth.authenticated && <AuthErrorBanner />}
      {children}
      <Routes>
        <Route
          path="/"
          element={auth.authenticated ? <Navigate to={homeRedirect} replace /> : (loggedOutHome ?? <Login onLogin={checkAuth} />)}
        />
        <Route
          path="/signin"
          element={auth.authenticated ? <Navigate to={homeRedirect} replace /> : <Login onLogin={checkAuth} forceSignIn />}
        />
        {extraRoutes}
        <Route path="/scanner/:hostname" element={<ScannerPublicProfile aboutPath={aboutPath} />} />
        <Route path={BOT_SCANNER_API_DOCS_PATH} element={<BotScannerApiDocsPage auth={auth} />} />
        {/* The docs' old in-dashboard URL, kept for bookmarks and shared links. */}
        <Route path="/:host/bot_scanner/api-access" element={<Navigate to={BOT_SCANNER_API_DOCS_PATH} replace />} />
        <Route
          path="/*"
          element={
            auth.authenticated
              ? <Dashboard {...dashboardProps} />
              : <Navigate to={auth.signed_out ? '/signin?error=signed_out' : '/signin'} replace />
          }
        />
      </Routes>
    </BrowserRouter>
  )
}
