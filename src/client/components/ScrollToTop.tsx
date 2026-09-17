import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

// BrowserRouter does not reset scroll on client-side navigation, so a link
// clicked while scrolled down leaves the next page at that same offset. Scroll
// to the top whenever the path changes. Placed inside <BrowserRouter>.
export default function ScrollToTop() {
  const { pathname } = useLocation()
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])
  return null
}
