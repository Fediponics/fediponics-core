import { useEffect, useRef, useState, type ReactNode } from 'react'
import WarningFields from './WarningFields.tsx'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'

export type ModerationAction =
  | 'sensitive' | 'delete' | 'silence' | 'disable' | 'suspend' | 'warning' | 'none'
  | 'unsilence' | 'unsuspend' | 'reject'

export interface WarningInput {
  text: string
  sendEmail: boolean
}

// Actions that record a strike, so take Mastodon's warning text and email flag.
const WARNABLE = new Set<ModerationAction>(['sensitive', 'silence', 'disable', 'suspend', 'warning'])

export function isWarnable(action: ModerationAction): boolean {
  return WARNABLE.has(action)
}

// Request fields for Mastodon's account action endpoint.
export function warningParams(warning: WarningInput): { text?: string; send_email_notification: boolean } {
  const text = warning.text.trim()
  return { ...(text ? { text } : {}), send_email_notification: warning.sendEmail }
}

interface Props {
  action: ModerationAction
  acct: string
  // Set when acting from a report.
  reportId?: string
  isLocal?: boolean
  isSpam?: boolean
  instanceHost: string | null
  // For the presets' {display_name}, {rules} and {report_category}.
  displayName?: string | null
  rules?: string[] | null
  reportCategory?: string | null
  loading: boolean
  // Shown in the modal, which stays open so the warning text isn't lost.
  error?: string
  onConfirm: (warning: WarningInput) => void
  onCancel: () => void
}

interface Bullet {
  key: string
  text: ReactNode
  warning: boolean
}

const CONFIRM_LABELS: Record<ModerationAction, string> = {
  sensitive: 'Mark sensitive',
  delete: 'Delete posts',
  silence: 'Limit account',
  disable: 'Freeze account',
  suspend: 'Suspend account',
  warning: 'Send warning',
  none: 'Close report',
  unsilence: 'Lift limit',
  unsuspend: 'Unsuspend account',
  reject: 'Reject signup',
}

function preamble(action: ModerationAction, acct: string): ReactNode {
  const strong = <strong>{acct}</strong>
  switch (action) {
    case 'sensitive':
      return <>You are about to <strong>mark</strong> some of {strong}'s posts as <strong>sensitive</strong>. This will:</>
    case 'delete':
      return <>You are about to <strong>remove</strong> some of {strong}'s posts. This will:</>
    case 'silence':
      return <>You are about to <strong>limit</strong> {strong}'s account. This will:</>
    case 'disable':
      return <>You are about to <strong>freeze</strong> {strong}'s account. This will:</>
    case 'suspend':
      return <>You are about to <strong>suspend</strong> {strong}'s account. This will:</>
    case 'warning':
      return <>You are about to send {strong} a warning. This will:</>
    case 'none':
      return <>You are about to close this report with no action. This will:</>
    case 'unsilence':
      return <>You are about to <strong>lift the limit</strong> on {strong}'s account. This will:</>
    case 'unsuspend':
      return <>You are about to <strong>unsuspend</strong> {strong}'s account. This will:</>
    case 'reject':
      return <>You are about to <strong>reject</strong> {strong}'s signup. This will:</>
  }
}

function buildBullets(action: ModerationAction, acct: string, reportId: string | undefined): Bullet[] {
  const bullets: Bullet[] = []
  const strong = <strong>{acct}</strong>

  if (action === 'sensitive') {
    bullets.push({ key: 'primary', warning: true, text: <>Mark the offending posts' media as sensitive</> })
  } else if (action === 'delete') {
    bullets.push({ key: 'primary', warning: true, text: <>Remove the offending posts</> })
  } else if (action === 'silence') {
    bullets.push({
      key: 'primary',
      warning: true,
      text: <>Severely limit {strong}'s reach by making their profile and contents only visible to people already following them</>,
    })
  } else if (action === 'disable') {
    bullets.push({
      key: 'primary',
      warning: true,
      text: <>Stop {strong} from signing in or using their account. Their profile and posts stay visible. Unfreezing is only possible on Mastodon</>,
    })
  } else if (action === 'suspend') {
    bullets.push({
      key: 'primary',
      warning: true,
      text: <>Suspend {strong}, making their profile and contents inaccessible and impossible to interact with</>,
    })
  } else if (action === 'warning') {
    bullets.push({ key: 'primary', warning: true, text: <>Send {strong} the warning below</> })
  } else if (action === 'unsilence') {
    bullets.push({ key: 'primary', warning: false, text: <>Make {strong}'s profile and posts visible to everyone again</> })
  } else if (action === 'unsuspend') {
    bullets.push({ key: 'primary', warning: false, text: <>Restore {strong}'s profile and posts, if they have not been deleted yet</> })
  } else if (action === 'reject') {
    bullets.push({ key: 'primary', warning: true, text: <>Delete {strong}'s pending account. This cannot be undone</> })
  }

  if (action === 'suspend') {
    bullets.push({
      key: 'delete-pending',
      warning: true,
      text: <>Delete {strong}'s profile and contents 30 days from now unless unsuspended</>,
    })
  }

  // Mastodon resolves every open report against the account for any account
  // action but "none" (which the warning sends). Deleting posts isn't one.
  if (action === 'silence' || action === 'suspend' || action === 'disable' || action === 'sensitive') {
    bullets.push({
      key: 'close-all',
      warning: true,
      text: <>Mark <strong>all</strong> open reports against {strong} as resolved</>,
    })
  } else if (reportId && action !== 'none') {
    bullets.push({ key: 'close-one', warning: false, text: <>Mark report #{reportId} as resolved</> })
  }

  if (isWarnable(action) || action === 'delete') {
    bullets.push({
      key: 'strike',
      warning: false,
      text: <>Record a strike against {strong} to help you escalate on future violations from this account</>,
    })
  }

  return bullets
}

export default function ConfirmActionModal({
  action, acct, reportId, isLocal = true, isSpam = false, instanceHost, displayName, rules, reportCategory,
  loading, error, onConfirm, onCancel,
}: Props) {
  // Mastodon notifies by default, except for actions on spam reports. A
  // warning always notifies: without it the user never sees the warning.
  const [text, setText] = useState('')
  const [sendEmail, setSendEmail] = useState(action === 'warning' || !isSpam)

  // Escape and backdrop clicks would lose typed text, so only Cancel closes then.
  // A ref, so Escape sees the latest text and onCancel (its loading guard changes).
  const dismiss = () => { if (!text.trim()) onCancel() }
  const dismissRef = useRef(dismiss)
  useEffect(() => { dismissRef.current = dismiss })

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismissRef.current()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [])

  const bullets = buildBullets(action, acct, reportId)
  const isDestructive = action === 'delete' || action === 'silence' || action === 'suspend' || action === 'disable' || action === 'reject'
  const warnable = isWarnable(action)
  const missingText = action === 'warning' && !text.trim()

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={dismiss}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-action-title"
        className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[calc(100vh-2rem)] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 pt-6 pb-4 border-b border-gray-100">
          <h2 id="confirm-action-title" className="text-lg font-semibold text-gray-900">Confirm moderation action against {acct}</h2>
        </div>

        <div className="px-6 py-4 space-y-4">
          <p className="text-sm text-gray-700">{preamble(action, acct)}</p>

          <ul className="space-y-2 list-none text-sm">
            {bullets.map((bullet) => (
              <li key={bullet.key} className={bullet.warning ? 'text-amber-700 font-medium' : 'text-gray-700'}>
                • {bullet.text}
              </li>
            ))}
          </ul>

          {warnable && (
            <WarningFields
              text={text}
              onTextChange={setText}
              sendEmail={sendEmail}
              onSendEmailChange={setSendEmail}
              isLocal={isLocal}
              required={action === 'warning'}
              instanceHost={instanceHost}
              context={{ acct, displayName, instance: instanceHost, rules, reportCategory }}
            />
          )}

          {error && <ApiErrorMessage error={error} />}
        </div>

        <div className="px-6 py-4 border-t border-gray-100 flex justify-end gap-3">
          <button
            onClick={onCancel}
            disabled={loading}
            className="px-4 py-2 text-sm rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 font-medium disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={() => onConfirm({ text, sendEmail: isLocal && sendEmail })}
            disabled={loading || missingText}
            className={`px-4 py-2 text-sm rounded-lg text-white font-medium disabled:opacity-50 ${
              isDestructive ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700'
            }`}
          >
            {loading ? 'Working…' : CONFIRM_LABELS[action]}
          </button>
        </div>
      </div>
    </div>
  )
}
