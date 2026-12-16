import type { ScanScope } from '../../../shared/timeline-scan-rules.ts'
import { Disclosure, StatusPill } from './controls.tsx'
import type { Config } from './types.ts'

// What Mastodon's public streams leave out (FanOutOnWriteService, streaming/index.js).
function unseenPosts(scope: ScanScope): string[] {
  return [
    'Replies to other people. A reply in the poster\'s own thread is included.',
    'Boosts. The original post is checked when it\'s first posted, if it\'s in scope.',
    'Unlisted, followers-only and private mention posts.',
    'Posts from accounts your server has limited, including every account on a server you\'ve limited.',
    ...(scope === 'local' ? [] : [
      'Posts from accounts on other servers that nobody here follows, unless a relay delivers them.',
      'Posts from other servers that arrive more than 6 hours after they were written.',
    ]),
    'Posts from accounts or servers the account it runs as blocks or mutes, from accounts that block it, and in languages its language filter leaves out.',
    'Posts that arrive while the stream is reconnecting.',
  ]
}

// The experimental note, the title with its status, and what the scan can't see.
export default function TimelineScanIntro({ config }: { config: Config }) {
  return (
    <>
      <div role="note" className="flex items-start gap-3 bg-amber-50 border border-amber-300 rounded-xl px-4 py-3">
        <span aria-hidden="true" className="text-lg leading-none mt-0.5">🧪</span>
        <div className="text-sm text-amber-900">
          <p className="font-semibold">Experimental</p>
          <p className="mt-0.5">
            Timeline scan is still being tried out, so it might change or be removed. Tell us how it works for you,
            and what you'd change, at <a href="mailto:contact@fediponics.com" className="font-medium underline hover:text-amber-950">contact@fediponics.com</a>.
          </p>
        </div>
      </div>
      <div>
        <div className="flex items-center gap-3">
          <h2 className="text-xl font-bold text-gray-900">Timeline Scan</h2>
          <StatusPill config={config} />
        </div>
        <p className="text-sm text-gray-500 mt-1">
          Checks public posts as they reach your instance, and reports the ones your rules match.
          It reads Mastodon's live public timeline, so some posts never reach it.
        </p>
        <Disclosure title="What timeline scan can't see" className="mt-3">
          <p className="text-xs text-gray-500">Mastodon leaves these out of the public timeline, so no rule can match them.</p>
          <ul className="space-y-1.5 text-sm text-gray-600">
            {unseenPosts(config.scope).map((item) => (
              <li key={item} className="flex gap-2.5">
                <span className="mt-0.5 text-gray-400 shrink-0">•</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-gray-400">Edited posts are checked again when the edit arrives.</p>
        </Disclosure>
      </div>
    </>
  )
}
