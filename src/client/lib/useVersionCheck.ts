import { useRegisterSW } from 'virtual:pwa-register/react'

// Service worker's precache manifest is keyed by content hash, so a new SW
// is only detected when a frontend-affecting file actually changed - unlike
// polling a server-restart signal, which fires on every deploy including
// backend-only ones.
export function useVersionCheck(): { updateAvailable: boolean; applyUpdate: () => void } {
  const { needRefresh: [updateAvailable], updateServiceWorker } = useRegisterSW()

  return { updateAvailable, applyUpdate: () => void updateServiceWorker(true) }
}
