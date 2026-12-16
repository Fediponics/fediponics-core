// "Share bot scanner settings" switch, with a link to the public page while it's on.
export function PublicProfileToggle({ on, saving, instanceUrl, onToggle }: {
  on: boolean
  saving: boolean
  instanceUrl: string
  onToggle: () => void
}) {
  return (
    <div className="flex items-center gap-2 px-1">
      <button
        onClick={onToggle}
        disabled={saving}
        className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors disabled:opacity-50 shrink-0 ${
          on ? 'bg-indigo-400' : 'bg-gray-200'
        }`}
      >
        <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
      </button>
      <span className={`text-xs font-medium ${on ? 'text-indigo-600' : 'text-gray-400'}`}>
        Share bot scanner settings
      </span>
      {on && (
        <a
          href={`/scanner/${new URL(instanceUrl).hostname}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-gray-400 hover:text-indigo-600"
        >
          view →
        </a>
      )}
    </div>
  )
}
