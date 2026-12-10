import * as Sentry from '@sentry/node'

// Extension seam for per-instance rows a deployment keeps outside core. Hooks
// run after the instance is committed (created) or first signed in to
// (activated); self-hosted registers none.

type InstanceHook = (instanceId: string) => void

// `linked`: an existing user added this instance, rather than it signing up.
export interface ActivationContext { linked: boolean }
type ActivatedHook = (instanceId: string, context: ActivationContext) => void

const createdHooks: InstanceHook[] = []
const activatedHooks: ActivatedHook[] = []

function addTo<H>(list: H[], fn: H): () => void {
  list.push(fn)
  return () => {
    const i = list.indexOf(fn)
    if (i !== -1) list.splice(i, 1)
  }
}

// Best-effort: a failing hook is reported, never allowed to block sign-in.
function runAll<A extends unknown[]>(list: ((...args: A) => void)[], label: string, ...args: A): void {
  for (const hook of list) {
    try {
      hook(...args)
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

export function addInstanceActivatedHook(fn: ActivatedHook): () => void {
  return addTo(activatedHooks, fn)
}

export function runInstanceCreatedHooks(instanceId: string): void {
  runAll(createdHooks, 'created', instanceId)
}

export function runInstanceActivatedHooks(instanceId: string, context: ActivationContext): void {
  runAll(activatedHooks, 'activated', instanceId, context)
}
