import * as Sentry from '@sentry/node'

// Extension seam for per-instance rows a deployment keeps outside core. Hooks
// run after the instance is committed (created) or first signed in to
// (activated); self-hosted registers none.

type InstanceHook = (instanceId: string) => void

const createdHooks: InstanceHook[] = []
const activatedHooks: InstanceHook[] = []

function addTo(list: InstanceHook[], fn: InstanceHook): () => void {
  list.push(fn)
  return () => {
    const i = list.indexOf(fn)
    if (i !== -1) list.splice(i, 1)
  }
}

// Best-effort: a failing hook is reported, never allowed to block sign-in.
function runAll(list: InstanceHook[], instanceId: string, label: string): void {
  for (const hook of list) {
    try {
      hook(instanceId)
    } catch (err) {
      console.error(`[instance-${label}] hook failed:`, err)
      Sentry.captureException(err)
    }
  }
}

// Each returns a function that removes the hook again.
export function addInstanceCreatedHook(fn: InstanceHook): () => void {
  return addTo(createdHooks, fn)
}

export function addInstanceActivatedHook(fn: InstanceHook): () => void {
  return addTo(activatedHooks, fn)
}

export function runInstanceCreatedHooks(instanceId: string): void {
  runAll(createdHooks, instanceId, 'created')
}

export function runInstanceActivatedHooks(instanceId: string): void {
  runAll(activatedHooks, instanceId, 'activated')
}
