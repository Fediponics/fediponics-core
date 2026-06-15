import { useState } from 'react'
import { elevationUrl } from '../../lib/api.ts'

export function WelcomePostSection({
  welcomePostEnabled, setWelcomePostEnabled,
  welcomePostTemplate, setWelcomePostTemplate,
  welcomePostVisibility, setWelcomePostVisibility,
  welcomePostMinSeconds, setWelcomePostMinSeconds,
  welcomePostTooFastReplyEnabled, setWelcomePostTooFastReplyEnabled,
  welcomePostTooFastReplyScore, setWelcomePostTooFastReplyScore,
  welcomePostTooFastFavEnabled, setWelcomePostTooFastFavEnabled,
  welcomePostTooFastFavScore, setWelcomePostTooFastFavScore,
  welcomePostTooFastBoostEnabled, setWelcomePostTooFastBoostEnabled,
  welcomePostTooFastBoostScore, setWelcomePostTooFastBoostScore,
  scopeError,
}: {
  welcomePostEnabled: boolean; setWelcomePostEnabled: (v: boolean) => void
  welcomePostTemplate: string; setWelcomePostTemplate: (v: string) => void
  welcomePostVisibility: 'public' | 'unlisted' | 'private' | 'direct'; setWelcomePostVisibility: (v: 'public' | 'unlisted' | 'private' | 'direct') => void
  welcomePostMinSeconds: number; setWelcomePostMinSeconds: (v: number) => void
  welcomePostTooFastReplyEnabled: boolean; setWelcomePostTooFastReplyEnabled: (v: boolean) => void
  welcomePostTooFastReplyScore: number; setWelcomePostTooFastReplyScore: (v: number) => void
  welcomePostTooFastFavEnabled: boolean; setWelcomePostTooFastFavEnabled: (v: boolean) => void
  welcomePostTooFastFavScore: number; setWelcomePostTooFastFavScore: (v: number) => void
  welcomePostTooFastBoostEnabled: boolean; setWelcomePostTooFastBoostEnabled: (v: boolean) => void
  welcomePostTooFastBoostScore: number; setWelcomePostTooFastBoostScore: (v: number) => void
  scopeError: string | null
}) {
  const [open, setOpen] = useState(false)

  const scopeErrorBanner = scopeError ? (
    <div className="px-3 py-2.5 bg-red-50 border border-red-300 rounded-lg flex items-start gap-2">
      <span className="text-red-500 text-base leading-none mt-0.5 flex-shrink-0">⚠</span>
      <div className="flex-1">
        <p className="text-xs font-medium text-red-700">{scopeError}</p>
        <a
          href={elevationUrl()}
          className="text-xs font-semibold text-red-800 underline hover:text-red-900 mt-1 inline-block"
        >
          Grant write access →
        </a>
      </div>
    </div>
  ) : null

  return (
    <div className="pt-4 border-t border-gray-100">
      <div className="flex items-center gap-2">
        <button
          onClick={() => setOpen(!open)}
          className="flex items-center gap-2 flex-1 text-left"
        >
          <svg className={`w-3.5 h-3.5 text-gray-400 flex-shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
          <span className="text-sm font-semibold text-gray-700">Welcome post</span>
        </button>
        <button
          onClick={() => setWelcomePostEnabled(!welcomePostEnabled)}
          className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors flex-shrink-0 ${welcomePostEnabled ? 'bg-indigo-500' : 'bg-gray-200'}`}
        >
          <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${welcomePostEnabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
        </button>
      </div>

      {open && (
      <div className="mt-3">
      <p className="text-xs text-gray-400 mb-3">Post a greeting to new users and flag suspiciously fast interactions as a bot signal.</p>

      {scopeErrorBanner && <div className="mb-3">{scopeErrorBanner}</div>}

      {welcomePostEnabled && (
        <div className="space-y-3 border border-gray-100 rounded-lg p-3">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Post template</label>
            <textarea
              value={welcomePostTemplate}
              onChange={(e) => setWelcomePostTemplate(e.target.value)}
              placeholder="Welcome to the server, @{{username}}!"
              rows={2}
              maxLength={480}
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
            />
            <p className="text-xs text-gray-400 mt-1">Use <code className="bg-gray-100 px-1 rounded">{'{{username}}'}</code> to mention the new user. Leave blank to use the default. Max 480 characters.</p>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Visibility</label>
            <select
              value={welcomePostVisibility}
              onChange={(e) => setWelcomePostVisibility(e.target.value as typeof welcomePostVisibility)}
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
            >
              <option value="public">Public — appears on federated timeline</option>
              <option value="unlisted">Unlisted — recipient sees it, not on timelines</option>
              <option value="private">Followers only</option>
              <option value="direct">Direct message</option>
            </select>
            <p className="text-xs text-gray-400 mt-1">Unlisted is recommended to avoid cluttering the federated timeline.</p>
          </div>

          <div className="pt-2 border-t border-gray-100">
            <p className="text-xs font-medium text-gray-600 mb-2">Bot signals — flag interactions faster than:</p>
            <div className="flex items-center gap-2 mb-3">
              <input
                type="number"
                min={1}
                max={3600}
                value={welcomePostMinSeconds}
                onChange={(e) => setWelcomePostMinSeconds(Number(e.target.value))}
                className="w-20 px-2 py-1 border border-gray-200 rounded-lg text-sm text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <span className="text-xs text-gray-500">seconds after the welcome post</span>
            </div>

            <div className="border border-gray-100 rounded-lg divide-y divide-gray-100">
              {[
                { label: 'Reply', enabled: welcomePostTooFastReplyEnabled, setEnabled: setWelcomePostTooFastReplyEnabled, score: welcomePostTooFastReplyScore, setScore: setWelcomePostTooFastReplyScore },
                { label: 'Favourite', enabled: welcomePostTooFastFavEnabled, setEnabled: setWelcomePostTooFastFavEnabled, score: welcomePostTooFastFavScore, setScore: setWelcomePostTooFastFavScore },
                { label: 'Boost', enabled: welcomePostTooFastBoostEnabled, setEnabled: setWelcomePostTooFastBoostEnabled, score: welcomePostTooFastBoostScore, setScore: setWelcomePostTooFastBoostScore },
              ].map(({ label, enabled, setEnabled, score, setScore }) => (
                <div key={label} className="px-3 py-2.5 flex items-center gap-2.5">
                  <button
                    onClick={() => setEnabled(!enabled)}
                    className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors flex-shrink-0 ${enabled ? 'bg-indigo-500' : 'bg-gray-200'}`}
                  >
                    <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
                  </button>
                  <span className={`text-sm flex-1 ${enabled ? 'text-gray-800' : 'text-gray-400'}`}>Too-fast {label.toLowerCase()}</span>
                  {enabled && (
                    <div className="flex items-center gap-2">
                      <label className="text-xs text-gray-500">Score</label>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={score}
                        onChange={(e) => setScore(Number(e.target.value))}
                        className="w-16 px-2 py-1 border border-gray-200 rounded-lg text-sm text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      </div>
      )}
    </div>
  )
}
