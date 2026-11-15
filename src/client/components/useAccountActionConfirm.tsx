import { useState, type ReactNode } from 'react'
import { apiSend, friendlyApiError, HandledApiError } from '../lib/api.ts'
import ConfirmActionModal, { warningParams, type WarningInput } from './ConfirmActionModal.tsx'

export type AccountAction = 'silence' | 'disable' | 'suspend' | 'unsilence' | 'unsuspend' | 'reject'

export interface PendingAccountAction {
  action: AccountAction
  accountId: string
  username: string | null
  // For the presets' {display_name}; falls back to the handle.
  displayName?: string | null
  // Remote accounts can't be emailed; defaults to local.
  domain?: string | null
}

async function sendAccountAction(
  { action, accountId, username }: PendingAccountAction, warning: WarningInput, scoresRef: string | undefined
): Promise<void> {
  const base = `/api/admin/accounts/${accountId}`
  const extra = scoresRef ? { scores_ref: scoresRef } : {}
  if (action === 'unsilence' || action === 'unsuspend' || action === 'reject') {
    await apiSend(`${base}/${action}`, { method: 'POST', json: { username, ...extra } })
  } else {
    await apiSend(`${base}/action`, { method: 'POST', json: { type: action, username, ...warningParams(warning), ...extra } })
  }
}

// Confirms an account action in the modal, then sends it. `onBusy` gets the
// account id while it runs (null after); `onDone` runs only on success. On
// failure the modal stays open with the error, keeping the warning text.
export function useAccountActionConfirm({ instanceHost, scoresRef, onBusy, onDone }: {
  instanceHost: string | null
  // Acting on dry-run results (their scores_ref): the server logs that run's reasons with the action.
  scoresRef?: string
  onBusy?: (accountId: string | null) => void
  onDone: (done: PendingAccountAction) => void | Promise<void>
}): { ask: (pending: PendingAccountAction) => void; modal: ReactNode } {
  const [pending, setPending] = useState<PendingAccountAction | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const ask = (next: PendingAccountAction) => {
    setError('')
    setPending(next)
  }

  const confirm = async (warning: WarningInput) => {
    if (!pending) return
    setLoading(true)
    setError('')
    onBusy?.(pending.accountId)
    try {
      await sendAccountAction(pending, warning, scoresRef)
    } catch (err) {
      if (!(err instanceof HandledApiError)) setError(friendlyApiError(err instanceof Error ? err.message : 'Action failed'))
      onBusy?.(null)
      setLoading(false)
      return
    }
    setPending(null)
    try {
      await onDone(pending)
    } catch (err) {
      // The action itself went through, so say so rather than invite a retry.
      if (!(err instanceof HandledApiError)) {
        alert(`The action was applied, but the page could not refresh: ${err instanceof Error ? err.message : 'unknown error'}`)
      }
    } finally {
      onBusy?.(null)
      setLoading(false)
    }
  }

  const modal = pending && (
    <ConfirmActionModal
      action={pending.action}
      acct={`@${pending.username ?? pending.accountId}${pending.domain ? `@${pending.domain}` : ''}`}
      isLocal={!pending.domain}
      instanceHost={instanceHost}
      displayName={pending.displayName}
      loading={loading}
      error={error}
      onConfirm={confirm}
      onCancel={() => { if (!loading) setPending(null) }}
    />
  )

  return { ask, modal }
}
