import { Link } from 'react-router-dom'
import FederationTab from './FederationTab.tsx'
import EmailDomainBlocksTab from './EmailDomainBlocksTab.tsx'
import IpBlocksTab from './IpBlocksTab.tsx'
import { BLOCK_SECTIONS, type BlockSection } from '../lib/blockSections.ts'

// Mastodon's three block lists under one sidebar tab, a section each.
export default function BlocksTab({ instanceHost, section }: { instanceHost: string; section: BlockSection }) {
  return (
    <div>
      <nav aria-label="Block lists" className="flex gap-1 border-b border-gray-200 mb-5 overflow-x-auto">
        {BLOCK_SECTIONS.map(s => (
          <Link
            key={s.id}
            to={`/${instanceHost}/blocks/${s.id}`}
            aria-current={s.id === section ? 'page' : undefined}
            className={`-mb-px flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${s.id === section
              ? 'border-indigo-500 text-indigo-700'
              : 'border-transparent text-gray-500 hover:text-gray-800 hover:border-gray-300'}`}
          >
            <span aria-hidden>{s.icon}</span>
            {s.label}
          </Link>
        ))}
      </nav>
      {section === 'domains' && <FederationTab />}
      {section === 'email' && <EmailDomainBlocksTab />}
      {section === 'ip' && <IpBlocksTab />}
    </div>
  )
}
