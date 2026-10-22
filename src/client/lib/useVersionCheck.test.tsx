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

const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000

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
  let location: { reload: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    registration.waiting = null
    registration.update = vi.fn(async () => {})
    updateServiceWorker.mockClear()
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: vi.fn(async () => registration) },
    })
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    location = { reload: vi.fn() }
    vi.stubGlobal('location', location)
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

  describe('polling for updates', () => {
    beforeEach(() => { vi.useFakeTimers() })

    async function registered() {
      await renderVersionCheck()
      swOptions.onRegisteredSW!('/sw.js', registration as unknown as ServiceWorkerRegistration)
    }

    it('checks for a new worker every hour', async () => {
      await registered()
      vi.advanceTimersByTime(HOUR - 1)
      expect(registration.update).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(registration.update).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(HOUR)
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
      vi.advanceTimersByTime(HOUR)
      expect(registration.update).not.toHaveBeenCalled()
    })

    it('swallows a failed check and tries again next time', async () => {
      await registered()
      registration.update.mockRejectedValueOnce(new Error('offline'))
      vi.advanceTimersByTime(HOUR)
      await Promise.resolve()
      vi.advanceTimersByTime(HOUR)
      expect(registration.update).toHaveBeenCalledTimes(2)
    })

    it('does nothing without a registration', async () => {
      await renderVersionCheck()
      swOptions.onRegisteredSW!('/sw.js', undefined)
      vi.advanceTimersByTime(HOUR)
      expect(registration.update).not.toHaveBeenCalled()
    })
  })
})
