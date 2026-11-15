// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup, waitFor } from '@testing-library/react'

interface SWOptions {
  onRegisteredSW?: (url: string, registration: ServiceWorkerRegistration | undefined) => void
  onNeedRefresh?: () => void
  onNeedReload?: () => void
}

let swOptions: SWOptions
const updateServiceWorker = vi.fn(async () => {})
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (options: SWOptions) => { swOptions = options; return { updateServiceWorker } },
}))

const MINUTE = 60 * 1000
const POLL = 30 * MINUTE

function worker() {
  return { postMessage: vi.fn() } as unknown as ServiceWorker & { postMessage: ReturnType<typeof vi.fn> }
}

// The registration the page sees; `waiting` can change between the snapshot at
// import and later reads, as a real install would.
const registration = { waiting: null as ServiceWorker | null, update: vi.fn(async () => {}) }

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
  document.dispatchEvent(new Event('visibilitychange'))
}

// Imported fresh per test: the module snapshots the waiting worker at load.
async function renderVersionCheck() {
  vi.resetModules()
  const { useVersionCheck } = await import('./useVersionCheck.ts')
  return renderHook(() => useVersionCheck())
}

describe('useVersionCheck', () => {
  let location: { reload: ReturnType<typeof vi.fn>; assign: ReturnType<typeof vi.fn>; origin: string; pathname: string }

  beforeEach(() => {
    registration.waiting = null
    registration.update = vi.fn(async () => {})
    updateServiceWorker.mockClear()
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: vi.fn(async () => registration) },
    })
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    location = { reload: vi.fn(), assign: vi.fn(), origin: new URL(document.baseURI).origin, pathname: '/current' }
    vi.stubGlobal('location', location)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })

  afterEach(() => {
    cleanup()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  describe('a new build', () => {
    it('offers the update when a worker turns up during the session', async () => {
      const { result } = await renderVersionCheck()
      registration.waiting = worker()
      act(() => { swOptions.onNeedRefresh!() })
      await waitFor(() => expect(result.current.updateAvailable).toBe(true))
    })

    it('lets a worker already waiting at load take over silently, with no prompt', async () => {
      const waiting = worker()
      registration.waiting = waiting
      const { result } = await renderVersionCheck()
      act(() => { swOptions.onNeedRefresh!() })
      await waitFor(() => expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' }))
      expect(result.current.updateAvailable).toBe(false)
    })

    describe('installed after this page loaded', () => {
      let entry: HTMLScriptElement
      beforeEach(() => {
        entry = document.head.appendChild(document.createElement('script'))
        entry.type = 'module'
        entry.src = '/assets/index-new.js'
      })
      afterEach(() => { entry.remove() })

      function serveWorkerScript(manifestEntry: string) {
        const fetchMock = vi.fn(async () => new Response(`precacheAndRoute([{url:"${manifestEntry}",revision:null}])`))
        vi.stubGlobal('fetch', fetchMock)
        return fetchMock
      }

      it('takes over silently when it precaches the build this page runs', async () => {
        const fetchMock = serveWorkerScript('assets/index-new.js')
        const { result } = await renderVersionCheck()
        const waiting = Object.assign(worker(), { scriptURL: '/sw.js' })
        registration.waiting = waiting
        act(() => { swOptions.onNeedRefresh!() })
        await waitFor(() => expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' }))
        expect(fetchMock).toHaveBeenCalledWith('/sw.js', { cache: 'no-store' })
        expect(result.current.updateAvailable).toBe(false)
      })

      it('prompts when it precaches a different build', async () => {
        serveWorkerScript('assets/index-newer.js')
        const { result } = await renderVersionCheck()
        const waiting = Object.assign(worker(), { scriptURL: '/sw.js' })
        registration.waiting = waiting
        act(() => { swOptions.onNeedRefresh!() })
        await waitFor(() => expect(result.current.updateAvailable).toBe(true))
        expect(waiting.postMessage).not.toHaveBeenCalled()
      })
    })

    it('still prompts when a newer worker replaced the one waiting at load', async () => {
      registration.waiting = worker()
      const { result } = await renderVersionCheck()
      registration.waiting = worker()
      act(() => { swOptions.onNeedRefresh!() })
      await waitFor(() => expect(result.current.updateAvailable).toBe(true))
    })
  })

  describe('applyUpdate', () => {
    it('activates the waiting worker and reloads once it takes control', async () => {
      const { result } = await renderVersionCheck()
      registration.waiting = worker()
      act(() => { result.current.applyUpdate() })
      await waitFor(() => expect(updateServiceWorker).toHaveBeenCalledWith(true))
      expect(location.reload).not.toHaveBeenCalled()
      swOptions.onNeedReload!()
      expect(location.reload).toHaveBeenCalledTimes(1)
    })

    it('just reloads when another tab already activated the worker', async () => {
      const { result } = await renderVersionCheck()
      act(() => { result.current.applyUpdate() })
      await waitFor(() => expect(location.reload).toHaveBeenCalledTimes(1))
      expect(updateServiceWorker).not.toHaveBeenCalled()
    })

    it('does not reload when a new worker takes control without a click', async () => {
      await renderVersionCheck()
      swOptions.onNeedReload!()
      expect(location.reload).not.toHaveBeenCalled()
    })
  })

  describe('automatic update', () => {
    // Only timers: waitFor and the hook's promises still need real microtasks.
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }) })

    async function withUpdate() {
      const hook = await renderVersionCheck()
      registration.waiting = worker()
      act(() => { swOptions.onNeedRefresh!() })
      await vi.waitFor(() => expect(hook.result.current.updateAvailable).toBe(true))
      return hook
    }

    async function settle() {
      await act(async () => { await Promise.resolve() })
    }

    describe('in a hidden tab', () => {
      it('applies the update once the tab has been hidden for five minutes', async () => {
        await withUpdate()
        act(() => { setVisibility('hidden') })
        act(() => { vi.advanceTimersByTime(5 * MINUTE - 1) })
        await settle()
        expect(updateServiceWorker).not.toHaveBeenCalled()
        act(() => { vi.advanceTimersByTime(1) })
        await vi.waitFor(() => expect(updateServiceWorker).toHaveBeenCalledWith(true))
        swOptions.onNeedReload!()
        expect(location.reload).toHaveBeenCalledTimes(1)
      })

      it('starts the wait over when the tab comes back in between', async () => {
        await withUpdate()
        act(() => { setVisibility('hidden') })
        act(() => { vi.advanceTimersByTime(4 * MINUTE) })
        act(() => { setVisibility('visible') })
        act(() => { setVisibility('hidden') })
        act(() => { vi.advanceTimersByTime(4 * MINUTE) })
        await settle()
        expect(updateServiceWorker).not.toHaveBeenCalled()
      })

      it('counts a tab already hidden when the update arrives', async () => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
        await withUpdate()
        act(() => { vi.advanceTimersByTime(5 * MINUTE) })
        await vi.waitFor(() => expect(updateServiceWorker).toHaveBeenCalledWith(true))
      })

      it('leaves a tab alone while a field has focus', async () => {
        const input = document.body.appendChild(document.createElement('input'))
        input.focus()
        try {
          await withUpdate()
          act(() => { setVisibility('hidden') })
          act(() => { vi.advanceTimersByTime(5 * MINUTE) })
          await settle()
          expect(updateServiceWorker).not.toHaveBeenCalled()
        } finally {
          input.remove()
        }
      })

      it('holds off while work is in progress, and resumes once released', async () => {
        await withUpdate()
        // After withUpdate's module reset, so it's the instance the hook uses.
        const { holdAutoUpdate } = await import('./autoUpdateHold.ts')
        const release = holdAutoUpdate()
        act(() => { setVisibility('hidden') })
        act(() => { vi.advanceTimersByTime(5 * MINUTE) })
        await settle()
        expect(updateServiceWorker).not.toHaveBeenCalled()
        act(() => { release() })
        act(() => { vi.advanceTimersByTime(5 * MINUTE) })
        await vi.waitFor(() => expect(updateServiceWorker).toHaveBeenCalledWith(true))
      })

      it('does nothing while no update is waiting', async () => {
        await renderVersionCheck()
        act(() => { setVisibility('hidden') })
        act(() => { vi.advanceTimersByTime(5 * MINUTE) })
        await settle()
        expect(updateServiceWorker).not.toHaveBeenCalled()
        expect(location.reload).not.toHaveBeenCalled()
      })
    })

    describe('on an in-app link click', () => {
      let link: HTMLAnchorElement
      beforeEach(() => {
        link = document.body.appendChild(document.createElement('a'))
        link.href = '/other'
      })
      afterEach(() => { link.remove() })

      function click(init: MouseEventInit = {}) {
        const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init })
        link.dispatchEvent(event)
        return event
      }

      it('loads the link target on the new build instead of routing in place', async () => {
        await withUpdate()
        expect(click().defaultPrevented).toBe(true)
        await vi.waitFor(() => expect(updateServiceWorker).toHaveBeenCalledWith(true))
        swOptions.onNeedReload!()
        expect(location.assign).toHaveBeenCalledWith(new URL('/other', document.baseURI).href)
        expect(location.reload).not.toHaveBeenCalled()
      })

      it('goes straight to the target when another tab already activated the worker', async () => {
        await withUpdate()
        registration.waiting = null
        click()
        await vi.waitFor(() => expect(location.assign).toHaveBeenCalledTimes(1))
      })

      it('leaves new-tab, external, and same-page links alone', async () => {
        await withUpdate()
        expect(click({ metaKey: true }).defaultPrevented).toBe(false)
        link.target = '_blank'
        expect(click().defaultPrevented).toBe(false)
        link.removeAttribute('target')
        link.href = 'https://example.com/other'
        expect(click().defaultPrevented).toBe(false)
        link.href = location.pathname
        expect(click().defaultPrevented).toBe(false)
      })

      it('leaves links alone while work is in progress', async () => {
        await withUpdate()
        const { holdAutoUpdate } = await import('./autoUpdateHold.ts')
        const release = holdAutoUpdate()
        expect(click().defaultPrevented).toBe(false)
        release()
      })

      it('leaves links alone while no update is waiting', async () => {
        await renderVersionCheck()
        expect(click().defaultPrevented).toBe(false)
      })
    })
  })

  describe('polling for updates', () => {
    beforeEach(() => { vi.useFakeTimers() })

    async function registered() {
      await renderVersionCheck()
      swOptions.onRegisteredSW!('/sw.js', registration as unknown as ServiceWorkerRegistration)
    }

    it('checks for a new worker every 30 minutes', async () => {
      await registered()
      vi.advanceTimersByTime(POLL - 1)
      expect(registration.update).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(registration.update).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(POLL)
      expect(registration.update).toHaveBeenCalledTimes(2)
    })

    it('checks when the tab comes back, but not again within five minutes', async () => {
      await registered()
      setVisibility('visible')
      expect(registration.update).not.toHaveBeenCalled()
      vi.advanceTimersByTime(5 * MINUTE + 1)
      setVisibility('hidden')
      expect(registration.update).not.toHaveBeenCalled()
      setVisibility('visible')
      expect(registration.update).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(MINUTE)
      setVisibility('visible')
      expect(registration.update).toHaveBeenCalledTimes(1)
    })

    it('skips the check while offline', async () => {
      await registered()
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
      vi.advanceTimersByTime(POLL)
      expect(registration.update).not.toHaveBeenCalled()
    })

    it('swallows a failed check and tries again next time', async () => {
      await registered()
      registration.update.mockRejectedValueOnce(new Error('offline'))
      vi.advanceTimersByTime(POLL)
      await Promise.resolve()
      vi.advanceTimersByTime(POLL)
      expect(registration.update).toHaveBeenCalledTimes(2)
    })

    it('does nothing without a registration', async () => {
      await renderVersionCheck()
      swOptions.onRegisteredSW!('/sw.js', undefined)
      vi.advanceTimersByTime(POLL)
      expect(registration.update).not.toHaveBeenCalled()
    })
  })
})
