import FediponicsWordmark from 'saas_else_core/components/FediponicsWordmark'

interface DashboardHeaderProps {
  onNavigateHome: () => void
  onLogout: () => void
  isCurrentAuthedHost: boolean
  onToggleNav: () => void
  ephemeralTokenMode: boolean
  // True whenever sign-out will actually delete the stored token. Drives
  // the button color and tooltip copy.
  tokenWillBeDeletedOnLogout: boolean
  // The features keeping the token, when it's kept.
  tokenKeptFor?: string[]
}

function listOf(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

export default function DashboardHeader({
  onNavigateHome, onLogout, isCurrentAuthedHost, onToggleNav, ephemeralTokenMode, tokenWillBeDeletedOnLogout, tokenKeptFor = [],
}: DashboardHeaderProps) {
  return (
    <header className="bg-white border-b border-gray-200 px-3 sm:px-6 py-3 flex items-center justify-between shrink-0">
      <div className="flex items-center gap-2">
        {isCurrentAuthedHost && (
          <button
            className="md:hidden p-2 rounded-lg hover:bg-gray-100 transition-colors"
            onClick={onToggleNav}
          >
            <svg className="w-5 h-5 text-gray-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
        )}
        <h1 className="contents">
          <button className="flex items-center gap-3 cursor-pointer" onClick={onNavigateHome}>
            <FediponicsWordmark className="h-8 sm:h-14 sm:-my-3 md:-ml-6" />
            <p className="hidden sm:block text-xs text-gray-400 font-normal">cultivate healthy communities</p>
          </button>
        </h1>
      </div>
      <div className="relative group">
        <button
          onClick={onLogout}
          className={`text-sm px-3 py-1.5 rounded-lg transition-colors ${
            tokenWillBeDeletedOnLogout
              ? 'bg-orange-500 text-white hover:bg-orange-600'
              : 'text-gray-500 hover:text-gray-800 hover:bg-gray-100'
          }`}
        >
          Sign out
        </button>
        <div className="absolute top-full right-0 mt-1 hidden group-hover:block z-50 pointer-events-none">
          <div className="w-56 bg-gray-800 text-white text-xs rounded-lg px-2.5 py-2 leading-snug">
            {ephemeralTokenMode
              ? 'Bot Scanner token storage is set to Ephemeral: signing out deletes the stored Mastodon auth token from this app, which signs out your other devices too.'
              : tokenWillBeDeletedOnLogout
                ? "Bot Scanner token storage is set to Store OAuth token, but nothing is currently using this token: signing out will delete it."
                : tokenKeptFor.length > 0
                  ? `Bot Scanner token storage is set to Store OAuth token: signing out keeps the stored Mastodon auth token, because ${listOf(tokenKeptFor)} ${tokenKeptFor.length > 1 ? 'use' : 'uses'} it.`
                  : "Bot Scanner token storage is set to Store OAuth token: signing out keeps the stored Mastodon auth token, since it's pinned for the bot scanner or onboarding."}
          </div>
        </div>
      </div>
    </header>
  )
}
