import { useState } from 'react'

export const BOT_SCANNER_API_DOCS_PATH = '/bot-scanner-api'

const PLACEHOLDER_INSTANCE = 'https://your.instance'

// Where the docs page's back link goes: the signed-in user's bot scanner, else home.
export function docsBackLink(instanceUrl?: string): { to: string; label: string } {
  let hostname = ''
  try { if (instanceUrl) hostname = new URL(instanceUrl).hostname } catch { /* unparseable: go home */ }
  return hostname ? { to: `/${hostname}/bot_scanner`, label: 'Back to bot scanner' } : { to: '/', label: 'Back' }
}

// Reference docs for the /bot-scanner/run endpoint, shown on the public
// BOT_SCANNER_API_DOCS_PATH page. Examples use the signed-in instance when there is one.
export default function BotScannerApiDocs({ instanceUrl }: { instanceUrl?: string }) {
  const [copied, setCopied] = useState(false)
  const appOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://your-app.example.com'
  const exampleInstance = instanceUrl || PLACEHOLDER_INSTANCE

  const curlExample = `curl -X POST ${appOrigin}/bot-scanner/run \\
  -H "Authorization: Bearer YOUR_MASTODON_TOKEN" \\
  -H "X-Mastodon-Instance: ${exampleInstance}" \\
  -H "Content-Type: application/json" \\
  -d '{"dry_run": false}'`

  const copyCurl = () => {
    void navigator.clipboard.writeText(curlExample)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="space-y-5">
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <h1 className="text-2xl font-semibold text-gray-900">API access</h1>
        <p className="text-sm text-gray-600 mt-1">
          Trigger a bot scan, or send due <a href="#welcome-posts" className="text-indigo-600 hover:underline">welcome posts</a>,
          from outside the app — cron job, CI, your own bot — by passing a Mastodon admin token per request. The token is
          never stored; possession of a valid admin token IS the auth. Scans work in any token storage mode; the API is how the
          tools run in Ephemeral mode, where this app holds no long-lived credential for your instance.
        </p>
      </div>

      <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
        <div className="flex items-baseline gap-3">
          <span className="shrink-0 w-6 h-6 rounded-full bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center justify-center">1</span>
          <h2 className="text-base font-semibold text-gray-800">Create a Mastodon access token</h2>
        </div>
        <p className="text-sm text-gray-600 pl-9">
          In your Mastodon instance, go to{' '}
          {instanceUrl ? (
            <a
              href={`${instanceUrl}/settings/applications/new`}
              target="_blank"
              rel="noreferrer noopener"
              className="text-indigo-600 hover:underline font-mono"
            >
              {instanceUrl}/settings/applications/new
            </a>
          ) : (
            <code className="font-mono bg-gray-50 px-1 rounded">{PLACEHOLDER_INSTANCE}/settings/applications/new</code>
          )}{' '}
          and create an application with these scopes:
        </p>
        <ul className="text-sm text-gray-600 list-disc list-inside space-y-1 pl-9">
          <li><code className="font-mono bg-gray-50 px-1 rounded">admin:read</code> — required</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">admin:write</code> — required (the scanner takes silence/freeze/suspend actions)</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">write:statuses</code> — only if welcome posts are enabled</li>
        </ul>
        <p className="text-sm text-gray-600 pl-9">Copy the application's access token from the Mastodon UI.</p>
      </section>

      <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
        <div className="flex items-baseline gap-3">
          <span className="shrink-0 w-6 h-6 rounded-full bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center justify-center">2</span>
          <h2 className="text-base font-semibold text-gray-800">POST to /bot-scanner/run</h2>
        </div>
        <div className="pl-9 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-gray-600">Replace <code className="font-mono bg-gray-50 px-1 rounded">YOUR_MASTODON_TOKEN</code> with the token from step 1{!instanceUrl && <> and <code className="font-mono bg-gray-50 px-1 rounded">{PLACEHOLDER_INSTANCE}</code> with your instance's address</>}.</p>
            <button
              onClick={copyCurl}
              className="px-3 py-1 text-xs border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50 shrink-0"
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="text-xs font-mono bg-gray-50 border border-gray-100 rounded p-3 overflow-x-auto whitespace-pre">{curlExample}</pre>
          <p className="text-sm text-gray-600">
            Set <code className="font-mono bg-gray-50 px-1 rounded">dry_run: true</code> in the body to preview without taking any actions.
          </p>
        </div>
      </section>

      <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
        <h2 className="text-base font-semibold text-gray-800">Response</h2>
        <p className="text-sm text-gray-600">
          On success the endpoint returns JSON with:
        </p>
        <ul className="text-sm text-gray-600 list-disc list-inside space-y-1 pl-1">
          <li><code className="font-mono bg-gray-50 px-1 rounded">ok</code> — always <code className="font-mono bg-gray-50 px-1 rounded">true</code> for 2xx responses</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">instance_url</code>, <code className="font-mono bg-gray-50 px-1 rounded">username</code> — echoed back from the verified token</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">dry_run</code>, <code className="font-mono bg-gray-50 px-1 rounded">checked</code>, <code className="font-mono bg-gray-50 px-1 rounded">actioned</code> — scan summary</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">preview</code> — array of per-account scoring details (the same shape the UI uses)</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">warnings</code> — non-fatal conditions worth noting (scope mismatches, orphan tokens in ephemeral mode)</li>
        </ul>
      </section>

      <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
        <h2 className="text-base font-semibold text-gray-800">Errors</h2>
        <p className="text-sm text-gray-600">
          Errors return JSON <code className="font-mono bg-gray-50 px-1 rounded">{'{ error }'}</code> with one of these statuses:
        </p>
        <ul className="text-sm text-gray-600 list-disc list-inside space-y-1 pl-1">
          <li><code className="font-mono bg-gray-50 px-1 rounded">400</code> — missing or malformed headers</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">401</code> — token rejected by Mastodon</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">402</code> — API access isn't enabled for this instance</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">403</code> — token holder is not an admin or moderator, OR the token's OAuth grant lacks <code className="font-mono bg-gray-50 px-1 rounded">admin:read</code></li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">404</code> — instance is not registered in this app (sign in via the UI first)</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">409</code> — a scan is already in progress for this instance</li>
          <li><code className="font-mono bg-gray-50 px-1 rounded">429</code> — rate limited; check the <code className="font-mono bg-gray-50 px-1 rounded">Retry-After</code> header</li>
        </ul>
      </section>

      <section id="welcome-posts" className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
        <h2 className="text-base font-semibold text-gray-800">Welcome posts: POST /onboarding/send</h2>
        <p className="text-sm text-gray-600">
          In Ephemeral token storage nothing sends welcome posts automatically, since no token is kept. Call this
          instead, for example from the same cron job: each call finds new sign-ups and sends the welcome posts that
          are due. They&apos;re posted as the account whose token makes the call, so use the account you want new
          members welcomed by. The token needs <code className="font-mono bg-gray-50 px-1 rounded">admin:read</code> and{' '}
          <code className="font-mono bg-gray-50 px-1 rounded">write:statuses</code>, plus{' '}
          <code className="font-mono bg-gray-50 px-1 rounded">write:media</code> for posts with an image. It's for Ephemeral
          mode only: with a stored token, welcome posts already send automatically from the account chosen in Settings.
        </p>
        <pre className="text-xs font-mono bg-gray-50 border border-gray-100 rounded p-3 overflow-x-auto whitespace-pre">{`curl -X POST ${appOrigin}/onboarding/send \\
  -H "Authorization: Bearer YOUR_MASTODON_TOKEN" \\
  -H "X-Mastodon-Instance: ${exampleInstance}"`}</pre>
        <p className="text-sm text-gray-600">
          It returns <code className="font-mono bg-gray-50 px-1 rounded">sent</code> (how many posts went out) and{' '}
          <code className="font-mono bg-gray-50 px-1 rounded">warnings</code> (for example a missing permission, or the
          hourly limit). Errors are as above, except <code className="font-mono bg-gray-50 px-1 rounded">409</code>, which
          means welcome posts are off, none is switched on, or the instance isn&apos;t in Ephemeral mode. It has its own
          limit of 1 request a minute per instance.
        </p>
      </section>

      <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-2">
        <h2 className="text-base font-semibold text-gray-800">Rate limits</h2>
        <p className="text-sm text-gray-600">
          Two stages:
        </p>
        <ul className="text-sm text-gray-600 list-disc list-inside space-y-1 pl-1">
          <li><strong>20 requests / minute per source IP</strong> — cheap pre-verification protection, hits before any Mastodon call</li>
          <li><strong>1 request / minute per instance</strong> — the operational ceiling, applied after token verification</li>
        </ul>
        <p className="text-sm text-gray-600">
          Pace your cron accordingly. If you also use scheduled scans inside this app, plan for both to share the
          Mastodon API rate limit on the token's user — see "Api key" on the scanner settings page to pin a dedicated
          bot account if heavy scanning gets in the way of your interactive work.
        </p>
      </section>
    </div>
  )
}
