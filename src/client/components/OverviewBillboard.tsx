import type { AuthStatus } from '../auth-types.ts'

// Core no-op. The SaaS layer overrides this via saas_else_core/components/OverviewBillboard.
export default function OverviewBillboard(_props: { auth: AuthStatus }) {
  return null
}
