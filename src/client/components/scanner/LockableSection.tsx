import type { ReactNode } from 'react'
import { PlanLockedNote } from './PlanLockedNote.tsx'

// Wraps a section with a locked note + a real disable.
export function LockableSection({ locked = false, children }: { locked?: boolean; children: ReactNode }) {
  if (!locked) return <>{children}</>
  return (
    <div>
      <PlanLockedNote />
      {/* Real <fieldset disabled>, not opacity/pointer-events (those don't stop keyboard input). */}
      <fieldset disabled className="border-0 m-0 p-0 opacity-50">{children}</fieldset>
    </div>
  )
}
