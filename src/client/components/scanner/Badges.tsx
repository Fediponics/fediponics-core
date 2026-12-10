import type { AccountStatus } from './types.ts'
import { SCANNER_ACTION_TRIGGER_LABEL, type ScannerAction, type ScannerActionTrigger } from '../../../shared/scanner-action-types.ts'

export function SourceBadge({ source, trigger, actorUsername }: {
  source: 'scanner' | 'admin'
  trigger?: ScannerActionTrigger | null
  actorUsername?: string | null
}) {
  return (
    <span className={`text-xs px-2 py-0.5 rounded-full ${
      source === 'scanner' ? 'bg-indigo-50 text-indigo-500' : 'bg-gray-50 text-gray-500'
    }`}>
      {source === 'scanner'
        ? trigger
          ? `scanner (${SCANNER_ACTION_TRIGGER_LABEL[trigger]})`
          : 'scanner'
        : actorUsername
          ? `@${actorUsername}`
          : 'admin'}
    </span>
  )
}

export function ScoreBadge({ score }: { score: number }) {
  const color =
    score >= 80
      ? 'bg-red-100 text-red-700 ring-red-200'
      : score >= 60
      ? 'bg-orange-100 text-orange-700 ring-orange-200'
      : score >= 40
      ? 'bg-yellow-100 text-yellow-700 ring-yellow-200'
      : 'bg-green-100 text-green-700 ring-green-200'
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold ring-1 ${color}`}>
      {score}
    </span>
  )
}

export function ActionBadge({ action, dry }: { action: ScannerAction | 'none'; dry?: boolean }) {
  const prefix = dry ? 'Would ' : ''
  if (action === 'suspended')
    return (
      <span className={`text-xs px-2 py-0.5 rounded-full ${dry ? 'bg-red-50 text-red-500 ring-1 ring-red-200 ring-dashed' : 'bg-red-100 text-red-700'}`}>
        {prefix}Suspend
      </span>
    )
  if (action === 'frozen')
    return (
      <span className={`text-xs px-2 py-0.5 rounded-full ${dry ? 'bg-yellow-50 text-yellow-600 ring-1 ring-yellow-200 ring-dashed' : 'bg-yellow-100 text-yellow-700'}`}>
        {prefix}Freeze
      </span>
    )
  if (action === 'silenced')
    return (
      <span className={`text-xs px-2 py-0.5 rounded-full ${dry ? 'bg-orange-50 text-orange-500 ring-1 ring-orange-200 ring-dashed' : 'bg-orange-100 text-orange-700'}`}>
        {prefix}Silence/Limit
      </span>
    )
  if (action === 'sensitized')
    return (
      <span className="text-xs px-2 py-0.5 rounded-full bg-purple-50 text-purple-700">
        Sensitive
      </span>
    )
  if (action === 'unsuspended' || action === 'unsilenced' || action === 'unfrozen')
    return (
      <span className="text-xs px-2 py-0.5 rounded-full bg-green-50 text-green-700">
        {action === 'unsuspended' ? 'Unsuspend' : action === 'unsilenced' ? 'Unsilence' : 'Unfreeze'}
      </span>
    )
  if (action === 'approved')
    return (
      <span className="text-xs px-2 py-0.5 rounded-full bg-green-50 text-green-700">
        Approve
      </span>
    )
  if (action === 'rejected')
    return (
      <span className="text-xs px-2 py-0.5 rounded-full bg-violet-100 text-violet-700">
        Reject
      </span>
    )
  return (
    <span className="text-xs bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">
      No action
    </span>
  )
}

export function AccountStatusBadges({ status, hideActive }: { status: AccountStatus | null; hideActive?: boolean }) {
  if (!status) return <span className="text-xs text-gray-300 italic">status unknown</span>

  const badges: { label: string; color: string }[] = []

  if (status.suspended) badges.push({ label: 'Suspended', color: 'bg-red-100 text-red-700' })
  if (status.silenced) badges.push({ label: 'Silenced/Limited', color: 'bg-orange-100 text-orange-700' })
  if (status.disabled) badges.push({ label: 'Disabled/Frozen', color: 'bg-gray-200 text-gray-600' })
  if (!status.approved) badges.push({ label: 'Pending', color: 'bg-yellow-100 text-yellow-700' })
  if (!status.confirmed) badges.push({ label: 'Unconfirmed', color: 'bg-blue-50 text-blue-600' })
  // In lists where most rows are healthy (e.g. the Last scan no-action panel),
  // every row would otherwise show the same green "Active" — pure noise. The
  // caller opts into the badge with `hideActive=false` (the default) when
  // absence-of-badge isn't a strong enough signal.
  if (badges.length === 0 && !hideActive) badges.push({ label: 'Active', color: 'bg-green-100 text-green-700' })

  return (
    <span className="flex items-center gap-1 flex-wrap">
      {badges.map((b) => (
        <span key={b.label} className={`text-xs px-1.5 py-0.5 rounded-full ${b.color}`}>
          {b.label}
        </span>
      ))}
    </span>
  )
}

export function ReasonsPanel({ reasons, rawScore }: { reasons: string[]; rawScore?: number }) {
  return (
    <div className="border-t border-gray-100 px-4 py-3 bg-gray-50">
      <p className="text-xs font-semibold text-gray-600 mb-2">
        Signals detected ({reasons.length}){rawScore !== undefined && rawScore > 100 ? <span className="font-normal text-gray-400 ml-2">(raw score: {rawScore})</span> : null}:
      </p>
      {reasons.length === 0 ? (
        <p className="text-xs text-gray-400">No specific signals flagged.</p>
      ) : (
        <ul className="space-y-1">
          {reasons.map((reason, i) => (
            <li key={i} className="text-xs text-gray-700 flex items-start gap-2">
              <span className="text-orange-500 mt-0.5">•</span>
              {reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
