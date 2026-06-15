import { useEffect, type ReactNode } from 'react'

type Action = 'sensitive' | 'delete' | 'silence' | 'suspend' | 'warning' | 'none'

interface Props {
  action: Action
  acct: string
  reportId: string
  isLocal: boolean
  isSpam: boolean
  loading: boolean
  onConfirm: () => void
  onCancel: () => void
}

interface Bullet {
  key: string
  text: ReactNode
  warning: boolean
}

function preamble(action: Action, acct: string): ReactNode {
  const strong = <strong>{acct}</strong>
  switch (action) {
    case 'sensitive':
      return <>You are about to <strong>mark</strong> some of {strong}'s posts as <strong>sensitive</strong>. This will:</>
    case 'delete':
      return <>You are about to <strong>remove</strong> some of {strong}'s posts. This will:</>
    case 'silence':
      return <>You are about to <strong>limit</strong> {strong}'s account. This will:</>
    case 'suspend':
      return <>You are about to <strong>suspend</strong> {strong}'s account. This will:</>
    case 'warning':
      return <>You are about to send {strong} a warning. This will:</>
    case 'none':
      return <>You are about to close this report with no action. This will:</>
  }
}

function buildBullets(action: Action, acct: string, reportId: string, isLocal: boolean, isSpam: boolean): Bullet[] {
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
  } else if (action === 'suspend') {
    bullets.push({
      key: 'primary',
      warning: true,
      text: <>Suspend {strong}, making their profile and contents inaccessible and impossible to interact with</>,
    })
  } else if (action === 'warning') {
    bullets.push({ key: 'primary', warning: true, text: <>Send {strong} a warning email</> })
  }

  if (action === 'suspend') {
    bullets.push({
      key: 'delete-pending',
      warning: true,
      text: <>Delete {strong}'s profile and contents 30 days from now unless unsuspended</>,
    })
  }

  if (action === 'silence' || action === 'suspend') {
    bullets.push({
      key: 'close-all',
      warning: true,
      text: <>Mark <strong>all</strong> reports against {strong} as resolved</>,
    })
  } else if (action !== 'none' && action !== 'warning') {
    bullets.push({ key: 'close-one', warning: false, text: <>Mark report #{reportId} as resolved</> })
  }

  if (action !== 'none' && action !== 'warning') {
    bullets.push({
      key: 'strike',
      warning: false,
      text: <>Record a strike against {strong} to help you escalate on future violations from this account</>,
    })
  }

  if (isLocal && !isSpam && action !== 'none' && action !== 'warning') {
    bullets.push({ key: 'email', warning: false, text: <>Send {strong} a warning email</> })
  }

  return bullets
}

export default function ConfirmActionModal({ action, acct, reportId, isLocal, isSpam, loading, onConfirm, onCancel }: Props) {
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
    // onCancel intentionally omitted — Escape always means "cancel", identity changes don't matter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const bullets = buildBullets(action, acct, reportId, isLocal, isSpam)
  const isDestructive = action === 'delete' || action === 'silence' || action === 'suspend'

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onCancel}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 pt-6 pb-4 border-b border-gray-100">
          <h2 className="text-lg font-semibold text-gray-900">Confirm moderation action against {acct}</h2>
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
            onClick={onConfirm}
            disabled={loading}
            className={`px-4 py-2 text-sm rounded-lg text-white font-medium disabled:opacity-50 ${
              isDestructive ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700'
            }`}
          >
            {loading ? 'Confirming…' : 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  )
}
