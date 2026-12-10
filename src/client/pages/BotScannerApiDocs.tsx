import { Link } from 'react-router-dom'
import BotScannerApiDocs, { docsBackLink } from '../components/BotScannerApiDocs.tsx'
import type { AuthStatus } from '../auth-types.ts'

// Public page, so the docs can be read before signing in. SaaS overrides the shell.
export default function BotScannerApiDocsPage({ auth }: { auth: AuthStatus }) {
  const instanceUrl = auth.authenticated ? auth.instance_url : undefined
  const back = docsBackLink(instanceUrl)

  return (
    <div className="min-h-screen bg-gray-50 p-4 py-8">
      <div className="max-w-3xl mx-auto space-y-5">
        <Link to={back.to} className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700">
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
          {back.label}
        </Link>
        <BotScannerApiDocs instanceUrl={instanceUrl} />
      </div>
    </div>
  )
}
