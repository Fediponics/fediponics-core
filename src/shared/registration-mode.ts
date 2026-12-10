export type RegistrationMode = 'approval' | 'open' | 'closed' | 'unknown'

// /api/v1/instance and /api/v2/instance disagree on shape: v1 has a boolean
// `registrations` plus top-level `approval_required`, v2 nests both under
// `registrations`. Read both; anything missing reads as 'unknown'.
export interface InstanceRegistrationInfo {
  approval_required?: boolean
  registrations?: boolean | { enabled?: boolean; approval_required?: boolean } | null
}

// `enabled` wins: single-user mode reports approval_required with
// registrations off, and no form is shown.
export function registrationModeOf(info: InstanceRegistrationInfo | null | undefined): RegistrationMode {
  if (!info) return 'unknown'
  const nested = typeof info.registrations === 'object' ? info.registrations : null
  const enabled = nested ? nested.enabled : info.registrations
  const approval = nested?.approval_required ?? info.approval_required
  if (enabled === false) return 'closed'
  if (approval === true) return 'approval'
  if (enabled === true && approval === false) return 'open'
  return 'unknown'
}
