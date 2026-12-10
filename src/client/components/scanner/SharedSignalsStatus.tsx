import { useEffect, useState } from 'react'
import { apiFetch } from '../../lib/api.ts'
import type { RemoteSignalsState, RemoteSignalsStatus, SignalsErrorCode } from '../../../shared/signals-api.ts'

// Self-hosted only: whether the Fediponics shared signals key works, so an
// admin doesn't have to read the server log to find out. Renders nothing
// without FEDIPONICS_API_KEY, which includes the hosted build.

const REFUSALS: Partial<Record<SignalsErrorCode, string>> = {
  invalid_key: 'The key in FEDIPONICS_API_KEY isn\'t recognised, or has been revoked.',
  domain_mismatch: 'The key belongs to a different instance than INSTANCE_DOMAIN.',
  ip_not_allowed: 'The key isn\'t allowed from this server\'s address.',
  no_subscription: 'This instance\'s Fediponics subscription isn\'t active.',
  lookup_revoked: 'Fediponics has turned off scoring for this organization.',
  sharing_off: 'Shared bot signals are turned off for this instance. Turn them on in its scanner settings at Fediponics.',
  not_approved: 'Waiting for Fediponics to approve contributions. Sign-ups are still scored.',
  daily_limit: 'Today\'s limit was reached. It resets within a day.',
}

function describe(status: RemoteSignalsStatus): string {
  return (status.code && REFUSALS[status.code]) ?? status.error ?? 'No response from Fediponics.'
}

function Line({ label, status, okText }: { label: string; status: RemoteSignalsStatus | undefined; okText: string }) {
  const when = status ? new Date(status.at).toLocaleString() : null
  return (
    <p className="text-xs">
      <span className="font-medium text-gray-700">{label}: </span>
      {!status
        ? <span className="text-gray-500">not tried since the server started.</span>
        : status.ok
          ? <span className="text-green-700">{okText} <span className="text-gray-400">({when})</span></span>
          : <span className={status.code === 'not_approved' ? 'text-amber-700' : 'text-red-600'}>
            {describe(status)} <span className="text-gray-400">({when})</span>
          </span>}
    </p>
  )
}

export default function SharedSignalsStatus() {
  const [state, setState] = useState<RemoteSignalsState | null>(null)

  useEffect(() => {
    let cancelled = false
    apiFetch('/api/scanner/shared-signals')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: RemoteSignalsState | null) => { if (!cancelled) setState(data) })
      .catch(() => { /* Optional: stays hidden. */ })
    return () => { cancelled = true }
  }, [])

  if (!state?.configured) return null
  return (
    <div className="pt-3 border-t border-gray-100">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Fediponics shared signals</p>
      <div className="border border-gray-100 rounded-lg px-3 py-2.5 space-y-1">
        <Line label="Scoring" status={state.calls.score} okText="Sign-ups are scored against shared signals." />
        <Line label="Contributing" status={state.calls.actioned} okText="Actioned accounts are shared." />
      </div>
    </div>
  )
}
