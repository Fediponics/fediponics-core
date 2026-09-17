import { elevationUrl } from '../../lib/api.ts'
import { formatTimeRemaining } from '../../lib/formatTimeRemaining.ts'

interface Props {
  scannerNotice: { disabled: boolean; message: string } | null
  scannerHasWrite: boolean | null
  tokenUsername: string | null
  currentUsername: string | null
  configEnabled: boolean
  writeCapableAvailable: boolean
  isRateLimited: boolean
  rateLimitedUntil: Date | null
  now: number
  onClearAlerts: () => void
}

export function ScannerStatusBanners({
  scannerNotice,
  scannerHasWrite,
  tokenUsername,
  currentUsername,
  configEnabled,
  writeCapableAvailable,
  isRateLimited,
  rateLimitedUntil,
  now,
  onClearAlerts,
}: Props) {
  // "Grant write access" elevates whichever account is logged in, NOT
  // the scanner's pinned token. When those differ, say so explicitly —
  // the button can't fix the scanner's token by itself.
  const loggedInAsScannerAccount = currentUsername != null && tokenUsername != null
    && currentUsername.toLowerCase() === tokenUsername.toLowerCase()
  return (
    <>
      {scannerNotice?.disabled && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 overflow-hidden">
          <div className="px-4 py-3">
            <p className="text-sm font-semibold text-amber-800">Bot scanning is currently disabled</p>
            {scannerNotice.message && (
              <p className="text-xs text-amber-700 mt-1">{scannerNotice.message}</p>
            )}
          </div>
        </div>
      )}

      {scannerHasWrite === false && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 overflow-hidden">
          <div className="px-4 py-3">
            <p className="text-sm font-semibold text-amber-800">
              {configEnabled ? 'Scanner is using' : 'Scanner is set to use'} a read-only token
              {tokenUsername ? ` (@${tokenUsername})` : ''}
            </p>
            <p className="text-xs text-amber-700 mt-1">
              {configEnabled
                ? 'Scoring still runs, but welcome posts and auto-actions (silence, freeze, suspend) cannot be performed until the scanner has a token with write access.'
                : 'If you turn the scanner on, scoring will run but welcome posts and auto-actions (silence, freeze, suspend) will be skipped until the scanner has a token with write access.'}
            </p>
            {writeCapableAvailable ? (
              <p className="text-xs text-amber-700 mt-1">
                A write-capable token is connected to this instance — pin it in <span className="font-medium">API key settings</span> below to enable automations.
              </p>
            ) : (
              <>
                {!loggedInAsScannerAccount && currentUsername && (
                  <p className="text-xs text-amber-700 mt-1">
                    You're logged in as <span className="font-medium">@{currentUsername}</span>, a different account. Granting write access below elevates <span className="font-medium">@{currentUsername}</span> (not @{tokenUsername}) — afterwards, pin @{currentUsername} as the scanner's token in <span className="font-medium">API key settings</span> below to actually use it.
                  </p>
                )}
                <a
                  href={elevationUrl()}
                  className="inline-block mt-1.5 text-xs font-semibold text-amber-900 underline hover:text-amber-950"
                >
                  {currentUsername ? `Grant write access to @${currentUsername} →` : 'Grant write access →'}
                </a>
              </>
            )}
          </div>
        </div>
      )}

      {isRateLimited && rateLimitedUntil && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3">
            <div>
              <span className="text-sm font-semibold text-amber-800">Scanner paused — rate limit</span>
              <span className="text-xs text-amber-600 ml-2">Resumes {formatTimeRemaining(rateLimitedUntil, now)}</span>
            </div>
            <button onClick={onClearAlerts} className="text-xs text-amber-400 hover:text-amber-700">✕ Dismiss</button>
          </div>
        </div>
      )}
    </>
  )
}
