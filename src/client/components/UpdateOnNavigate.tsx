import { useEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'

// Mounted once an update is waiting: the next page change loads the new
// build, since the user is leaving the current screen anyway. Link clicks are
// caught earlier in useVersionCheck; this covers navigate() calls and
// back/forward. Redirects (replace) don't count. Placed inside <BrowserRouter>.
export default function UpdateOnNavigate({ onNavigate }: { onNavigate: () => void }) {
  const { pathname } = useLocation()
  const navigationType = useNavigationType()
  const lastPath = useRef(pathname)
  useEffect(() => {
    if (pathname === lastPath.current) return
    lastPath.current = pathname
    if (navigationType !== 'REPLACE') onNavigate()
  }, [pathname, navigationType, onNavigate])
  return null
}
