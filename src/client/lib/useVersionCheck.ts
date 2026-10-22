import { useRef, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'

// A new service worker that finished installing during an earlier page load
// sits in "waiting" until every tab on the old one is gone - and a plain
// refresh never frees it, because the reloading tab still counts as a client.
// Snapshot it before this load registers anything, so it can be told apart
// from a worker that turns up later in the session.
const waitingAtLoad: Promise<ServiceWorker | null> =
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator
    ? navigator.serviceWorker.getRegistration().then(r => r?.waiting ?? null, () => null)
    : Promise.resolve(null)

async function currentWaiting(): Promise<ServiceWorker | null> {
  if (!('serviceWorker' in navigator)) return null
  const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined)
  return registration?.waiting ?? null
}

const UPDATE_POLL_MS = 60 * 60 * 1000
const MIN_VISIBLE_CHECK_GAP_MS = 5 * 60 * 1000

// Browsers only re-check sw.js on real navigations (or ~daily), and in-app
// route changes don't count, so a long-lived tab would never see a new build.
function pollForUpdates(registration: ServiceWorkerRegistration): void {
  let lastCheck = Date.now()
  const check = () => {
    if (!navigator.onLine) return
    lastCheck = Date.now()
    // Rejects when offline or when sw.js fails to fetch; the next tick retries.
    registration.update().catch(() => {})
  }
  setInterval(check, UPDATE_POLL_MS)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck > MIN_VISIBLE_CHECK_GAP_MS) check()
  })
}

// Service worker's precache manifest is keyed by content hash, so a new SW
// is only detected when a frontend-affecting file actually changed - unlike
// polling a server-restart signal, which fires on every deploy including
// backend-only ones.
export function useVersionCheck(): { updateAvailable: boolean; applyUpdate: () => void } {
  const [updateAvailable, setUpdateAvailable] = useState(false)
  // Set once the user clicks Refresh, so the reload below only ever follows
  // an explicit click.
  const accepted = useRef(false)

  const { updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (registration) pollForUpdates(registration)
    },
    onNeedRefresh() {
      void Promise.all([waitingAtLoad, currentWaiting()]).then(([atLoad, waiting]) => {
        // Navigations are NetworkFirst (see vite.config.ts), so a page that
        // loaded with this worker already waiting is already running the new
        // build - there's nothing to prompt for. Just let the worker take
        // over, or the prompt would come back on every refresh until clicked.
        if (atLoad && waiting === atLoad) atLoad.postMessage({ type: 'SKIP_WAITING' })
        else setUpdateAvailable(true)
      })
    },
    // Fires when a new worker takes control. Without this the plugin reloads
    // unconditionally, which would also reload after the silent takeover
    // above, and reload other tabs mid-session when one tab accepts.
    onNeedReload() {
      if (accepted.current) window.location.reload()
    },
  })

  return {
    updateAvailable,
    applyUpdate: () => {
      void currentWaiting().then(waiting => {
        // No waiting worker means another tab already activated it; this tab
        // just needs to load the new build.
        if (!waiting) return window.location.reload()
        accepted.current = true
        void updateServiceWorker(true)
      })
    },
  }
}
