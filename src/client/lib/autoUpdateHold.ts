let holds = 0
const releaseListeners = new Set<() => void>()

// Work a reload would lose (e.g. a queued bulk add) holds off the automatic
// update reloads until released; the banner's Refresh still works. Per tab:
// another tab may still activate the new worker, but that never reloads
// this one (see onNeedReload in useVersionCheck).
export function holdAutoUpdate(): () => void {
  holds++
  let released = false
  return () => {
    if (released) return
    released = true
    holds--
    if (holds === 0) for (const listener of releaseListeners) listener()
  }
}

export function autoUpdateHeld(): boolean {
  return holds > 0
}

export function onAutoUpdateRelease(listener: () => void): () => void {
  releaseListeners.add(listener)
  return () => releaseListeners.delete(listener)
}
