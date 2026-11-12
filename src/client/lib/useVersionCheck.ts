import { useCallback, useEffect, useRef, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { autoUpdateHeld, onAutoUpdateRelease } from './autoUpdateHold.ts'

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

// The refresh that follows a deploy is also what makes the browser fetch the
// new sw.js, so that worker finishes installing after this page has already
// loaded the new build. Its precache list names the build's entry script; if
// that's the one this page runs, the page is already up to date.
async function precachesThisPage(worker: ServiceWorker): Promise<boolean> {
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
  if (!entry) return false
  const path = new URL(entry.src).pathname.replace(/^\//, '')
  try {
    const res = await fetch(worker.scriptURL, { cache: 'no-store' })
    return res.ok && (await res.text()).includes(`"${path}"`)
  } catch {
    return false
  }
}

const UPDATE_POLL_MS = 30 * 60 * 1000
const MIN_VISIBLE_CHECK_GAP_MS = 5 * 60 * 1000
const HIDDEN_RELOAD_DELAY_MS = 5 * 60 * 1000

function loadNewBuild(href: string | null): void {
  if (href) window.location.assign(href)
  else window.location.reload()
}

function isEditing(): boolean {
  const el = document.activeElement
  return el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'))
}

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
export function useVersionCheck(): { updateAvailable: boolean; applyUpdate: () => void; autoApplyUpdate: () => void } {
  const [updateAvailable, setUpdateAvailable] = useState(false)
  // Set once this tab decides to update, so the reload below never follows
  // another tab's activation.
  const accepted = useRef(false)
  // Where to land once the new build takes over; unset means reload in place.
  const target = useRef<string | null>(null)

  const { updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (registration) pollForUpdates(registration)
    },
    onNeedRefresh() {
      void Promise.all([waitingAtLoad, currentWaiting()]).then(async ([atLoad, waiting]) => {
        // Navigations go to the network (see vite.config.ts), so a page that
        // loaded with this worker already waiting, or whose build it
        // precaches, is already running the new build - there's nothing to
        // prompt for. Just let the worker take over, or the prompt would come
        // back on every refresh until clicked.
        if (waiting && (waiting === atLoad || await precachesThisPage(waiting))) {
          waiting.postMessage({ type: 'SKIP_WAITING' })
        } else {
          setUpdateAvailable(true)
        }
      })
    },
    // Fires when a new worker takes control. Without this the plugin reloads
    // unconditionally, which would also reload after the silent takeover
    // above, and reload other tabs mid-session when one tab accepts.
    onNeedReload() {
      if (accepted.current) loadNewBuild(target.current)
    },
  })

  const updateTo = useCallback((href?: string) => {
    if (href) target.current = href
    void currentWaiting().then(waiting => {
      // No waiting worker means another tab already activated it; this tab
      // just needs to load the new build.
      if (!waiting) return loadNewBuild(target.current)
      accepted.current = true
      void updateServiceWorker(true)
    })
  }, [updateServiceWorker])

  const applyUpdate = useCallback(() => updateTo(), [updateTo])

  const autoApplyUpdate = useCallback(() => {
    if (!autoUpdateHeld()) updateTo()
  }, [updateTo])

  // A tab hidden for a while can reload without interrupting anyone, unless
  // a field still has focus (its input would be lost).
  useEffect(() => {
    if (!updateAvailable) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const applyIfAway = () => {
      if (document.visibilityState === 'hidden' && !isEditing()) autoApplyUpdate()
    }
    const restartTimer = () => {
      clearTimeout(timer)
      if (document.visibilityState === 'hidden') timer = setTimeout(applyIfAway, HIDDEN_RELOAD_DELAY_MS)
    }
    restartTimer()
    document.addEventListener('visibilitychange', restartTimer)
    const stopListening = onAutoUpdateRelease(restartTimer)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', restartTimer)
      stopListening()
    }
  }, [updateAvailable, autoApplyUpdate])

  // An in-app link loads its target on the new build directly, before the
  // old build renders it.
  useEffect(() => {
    if (!updateAvailable) return
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      if (autoUpdateHeld()) return
      const link = e.target instanceof Element ? e.target.closest('a[href]') : null
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download')) return
      if (link.target && link.target !== '_self') return
      const url = new URL(link.href)
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return
      e.preventDefault()
      updateTo(url.href)
    }
    // Capture phase, so this runs before React Router's <Link> handler,
    // which then sees defaultPrevented and stays out.
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [updateAvailable, updateTo])

  return { updateAvailable, applyUpdate, autoApplyUpdate }
}
