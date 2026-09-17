import { Link } from 'react-router-dom'
import IpqsCacheTab from './IpqsCacheTab.tsx'
import DomainRdapCacheTab from './DomainRdapCacheTab.tsx'
import SfsCacheTab from './SfsCacheTab.tsx'

type CacheKey = 'ipqs' | 'rdap' | 'sfs'

const CACHES: { key: CacheKey; label: string }[] = [
  { key: 'ipqs', label: 'IPQS' },
  { key: 'rdap', label: 'RDAP' },
  { key: 'sfs', label: 'StopForumSpam' },
]

interface CacheAdminTabProps {
  detailSegment: string | undefined
}

export default function CacheAdminTab({ detailSegment }: CacheAdminTabProps) {
  const active: CacheKey = CACHES.some(c => c.key === detailSegment) ? (detailSegment as CacheKey) : 'ipqs'

  return (
    <div>
      <div className="flex gap-1 mb-6 bg-gray-100 rounded-xl p-1 w-fit">
        {CACHES.map(({ key, label }) => (
          <Link
            key={key}
            to={`/cache/${key}`}
            className={`px-4 py-1.5 text-sm rounded-lg font-medium transition-colors ${active === key ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-500 hover:text-gray-700'}`}
          >
            {label}
          </Link>
        ))}
      </div>
      {active === 'ipqs' && <IpqsCacheTab />}
      {active === 'rdap' && <DomainRdapCacheTab />}
      {active === 'sfs' && <SfsCacheTab />}
    </div>
  )
}
