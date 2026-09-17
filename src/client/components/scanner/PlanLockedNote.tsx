import type { ReactNode } from 'react'

// Shared "not on your plan" note. Pass `children` for the specific message;
// never name a tier (Basic/Standard/Premium), just say an upgrade unlocks it.
export function PlanLockedNote({ children }: { children?: ReactNode } = {}) {
  return (
    <p className="text-xs text-amber-700 bg-amber-50 rounded px-2 py-1 mb-2">
      🔒 {children ?? 'Custom lists require a plan upgrade: showing default values.'}
    </p>
  )
}
