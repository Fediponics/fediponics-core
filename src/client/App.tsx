import { type ReactNode } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import Login from './pages/Login.tsx'
import Dashboard from './pages/Dashboard.tsx'
import ScannerPublicProfile from './pages/ScannerPublicProfile.tsx'
import { useAuthState } from './lib/useAuthState.ts'
import { AuthStatus } from './auth-types.ts'

interface DashboardProps {
  auth: AuthStatus
  onLogout: () => void
  onInstanceColorChange: (tokenId: number, color: string | null) => void
}

// Injection surface for the SaaS layer (mirrors DashboardExtension). With no
// props, App is a complete standalone OSS moderation app.
interface AppProps {
  // Side effect on every auth refresh (e.g. Sentry.setUser).
  onAuthChange?: (data: AuthStatus) => void
  // Override the authed catch-all view (e.g. SaaS dashboard with operator tabs).
  renderDashboard?: (props: DashboardProps) => ReactNode
  // Extra <Route> elements inserted before /scanner and the catch-all
  // (e.g. marketing pages).
  extraRoutes?: ReactNode
  // Rendered inside the router, before <Routes> (e.g. analytics tracker).
  children?: ReactNode
}

export default function App({ onAuthChange, renderDashboard, extraRoutes, children }: AppProps = {}) {
  const { auth, checkAuth, handleInstanceColorChange } = useAuthState(onAuthChange)

  if (auth === null) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-gray-500">Loading...</div>
      </div>
    )
  }

  const homeRedirect = auth.instance_url ? `/${new URL(auth.instance_url).hostname}/bot_scanner` : '/'
  const dashboardProps: DashboardProps = { auth, onLogout: checkAuth, onInstanceColorChange: handleInstanceColorChange }

  return (
    <BrowserRouter>
      {children}
      <Routes>
        <Route
          path="/"
          element={auth.authenticated ? <Navigate to={homeRedirect} replace /> : <Login onLogin={checkAuth} />}
        />
        <Route
          path="/signin"
          element={auth.authenticated ? <Navigate to={homeRedirect} replace /> : <Login onLogin={checkAuth} forceSignIn />}
        />
        {extraRoutes}
        <Route path="/scanner/:hostname" element={<ScannerPublicProfile />} />
        <Route
          path="/*"
          element={
            auth.authenticated
              ? (renderDashboard ? renderDashboard(dashboardProps) : <Dashboard {...dashboardProps} />)
              : <Navigate to="/" replace />
          }
        />
      </Routes>
    </BrowserRouter>
  )
}
