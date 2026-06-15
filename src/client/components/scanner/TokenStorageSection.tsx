// Panel-only component: just the two radios (Store / Ephemeral) with brief
// descriptions. The detailed ephemeral content (API docs link, welcome-post
// warning, logout footnote) lives in EphemeralModeInfo and gets rendered as
// the main below-header content when ephemeral is on — see TriggerModeSection.
export function TokenStorageSection({
  ephemeralTokenMode,
  setEphemeralTokenMode,
}: {
  ephemeralTokenMode: boolean
  // Side-effect-aware setter: callers (BotScannerTab) also disable
  // interval/webhook polling when ephemeral is turned on.
  setEphemeralTokenMode: (v: boolean) => void
}) {
  return (
    <div className="border border-gray-100 rounded-lg divide-y divide-gray-100">
      <label className={`flex items-start gap-2.5 px-3 py-2.5 cursor-pointer ${!ephemeralTokenMode ? 'bg-indigo-50' : ''}`}>
        <input
          type="radio"
          name="token-storage"
          className="mt-1 h-4 w-4 text-indigo-600 focus:ring-indigo-500"
          checked={!ephemeralTokenMode}
          onChange={() => setEphemeralTokenMode(false)}
        />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-gray-800">Store OAuth token</p>
          <p className="text-xs text-gray-500">Default. Scheduled scans, webhooks, and manual scans all work. The token stays in the app until you explicitly disconnect.</p>
        </div>
      </label>

      <label className={`flex items-start gap-2.5 px-3 py-2.5 cursor-pointer ${ephemeralTokenMode ? 'bg-indigo-50' : ''}`}>
        <input
          type="radio"
          name="token-storage"
          className="mt-1 h-4 w-4 text-indigo-600 focus:ring-indigo-500"
          checked={ephemeralTokenMode}
          onChange={() => setEphemeralTokenMode(true)}
        />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-gray-800">Ephemeral — API only</p>
          <p className="text-xs text-gray-500">
            Maximum security: the OAuth token is deleted from this app when you log out. Trigger scans via the bot-scanner API instead.
          </p>
        </div>
      </label>
    </div>
  )
}
