import { useNavigate, useParams } from 'react-router-dom'
import { createPortal } from 'react-dom'
import { apiFetch, onRateLimitUpdate } from '../lib/api.ts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AuthStatus, LinkedInstance } from '../auth-types.ts'
import InstanceChrome from '../components/InstanceChrome.tsx'
import { resolveInstanceColor } from '../lib/instanceColors.ts'
import AccountsTab from '../components/AccountsTab.tsx'
import ReportsTab from '../components/ReportsTab.tsx'
import FederationTab from '../components/FederationTab.tsx'
import EmailDomainBlocksTab from '../components/EmailDomainBlocksTab.tsx'
import IpBlocksTab from '../components/IpBlocksTab.tsx'
import BotScannerTab from '../components/BotScannerTab.tsx'
import BotScannerApiAccessTab from '../components/BotScannerApiAccessTab.tsx'
import SettingsTab from '../components/SettingsTab.tsx'
import ScannerActionsTab from '../components/ScannerActionsTab.tsx'
import NotificationsTab from '../components/NotificationsTab.tsx'
import ScannerStatsTab from '../components/ScannerStatsTab.tsx'
import AccountDetailTab from '../components/AccountDetailTab.tsx'
import ReportDetailTab from '../components/ReportDetailTab.tsx'
import ReviewLogTab from '../components/ReviewLogTab.tsx'
import { PermissionBadge } from '../components/PermissionBadge.tsx'

export interface DashboardTabDef { id: string; label: string; icon: string }

// Injection surface for the SaaS layer. With no extension supplied, the
// Dashboard is a complete standalone per-instance moderation app (OSS core).
export interface DashboardExtension {
  // Operator tab group shown in the owner/admin "Admin" flyout.
  appTabs?: DashboardTabDef[]
  // Extra links rendered at the bottom of the Admin flyout (e.g. analytics).
  adminLinks?: ReactNode
  // Pinned tabs in the sidebar footer (e.g. Pricing).
  footerTabs?: DashboardTabDef[]
  // Links rendered next to the footer tabs (e.g. About / FAQ).
  footerLinks?: ReactNode
  // Renders content for an active tab that isn't a core (per-instance) tab.
  // detailSegment and thirdSegment are already resolved for the current URL scheme.
  renderAppTab?: (ctx: { activeTab: string; detailSegment: string | undefined; thirdSegment: string | undefined; auth: AuthStatus }) => ReactNode
  // Optional decorative background image URL.
  backgroundImageUrl?: string
}

interface DashboardProps {
  auth: AuthStatus
  onLogout: () => void
  onInstanceColorChange: (tokenId: number, color: string | null) => void
  extension?: DashboardExtension
}

const INSTANCE_TABS: DashboardTabDef[] = [
  { id: 'bot_scanner', label: 'Bot Scanner', icon: '🤖' },
  { id: 'review_log', label: 'Review Log', icon: '🔍' },
  { id: 'scanner_actions', label: 'Action Log', icon: '📋' },
  { id: 'scanner_stats', label: 'Stats', icon: '📈' },
  { id: 'accounts', label: 'Accounts', icon: '👤' },
  { id: 'federation', label: 'Federation', icon: '🔗' },
  { id: 'email_domain_blocks', label: 'Email Blocks', icon: '✉️' },
  { id: 'ip_blocks', label: 'IP Blocks', icon: '🛡️' },
  { id: 'reports', label: 'Reports', icon: '🚩' },
]

const SETTINGS_TAB: DashboardTabDef = { id: 'settings', label: 'Settings', icon: '⚙️' }

// Tabs whose content this component renders directly. Anything else is
// delegated to extension.renderAppTab.
const CORE_RENDERED_IDS = new Set<string>([...INSTANCE_TABS.map(t => t.id), SETTINGS_TAB.id])

function NavButton({ tab, active, onClick, scannerStatus, small }: {
  tab: DashboardTabDef
  active: boolean
  onClick: () => void
  scannerStatus: ScannerStatus | null
  small?: boolean
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-2 px-3 rounded-lg font-medium transition-all text-left w-full ${
        small ? 'py-1.5 text-xs' : 'py-2 text-sm gap-2.5'
      } ${
        active ? 'bg-indigo-50/90 text-indigo-700' : 'bg-white/50 text-gray-600 hover:bg-white/80 hover:text-gray-900 hover:shadow'
      }`}
    >
      <span>{tab.icon}</span>
      <span className="flex-1">{tab.label}</span>
      {tab.id === 'bot_scanner' && scannerStatus && (
        scannerStatus.is_scanning ? (
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500" />
          </span>
        ) : scannerStatus.enabled ? (
          <span className="inline-flex rounded-full h-2 w-2 bg-green-500" />
        ) : (
          <span className="inline-flex rounded-full h-2 w-2 bg-gray-300" />
        )
      )}
    </button>
  )
}

interface ScannerStatus { enabled: boolean; is_scanning: boolean }

interface RateLimitInfo { limit: number; remaining: number; reset: string }

function formatReset(reset: string): string {
  const diff = Math.max(0, Math.floor((new Date(reset).getTime() - Date.now()) / 1000))
  if (diff < 60) return `in ${diff}s`
  const m = Math.floor(diff / 60)
  const s = diff % 60
  return `in ${m}m ${s}s`
}

export default function Dashboard({ auth, onLogout, onInstanceColorChange, extension }: DashboardProps) {
  const navigate = useNavigate()
  const { '*': tabParam } = useParams()

  const appTabs = extension?.appTabs ?? []
  const footerTabs = extension?.footerTabs ?? []
  const allTabs: DashboardTabDef[] = [...INSTANCE_TABS, ...appTabs, SETTINGS_TAB, ...footerTabs]
  const APP_ROUTE_IDS = new Set<string>([...appTabs.map(t => t.id), SETTINGS_TAB.id, ...footerTabs.map(t => t.id)])

  const segments = (tabParam ?? '').split('/')
  const isAppRoute = APP_ROUTE_IDS.has(segments[0])
  const tabSegment = isAppRoute ? segments[0] : (segments[1] || '')
  const detailSegment = isAppRoute ? segments[1] : segments[2]
  const thirdSegment = isAppRoute ? segments[2] : segments[3]
  const activeTab: string = (allTabs.find(t => t.id === tabSegment)?.id) ?? 'bot_scanner'
  const botScannerApiAccess = activeTab === 'bot_scanner' && detailSegment === 'api-access'
  const scannerActionsNotifications = activeTab === 'scanner_actions' && detailSegment === 'notifications'
  const accountDetailId = activeTab === 'accounts' && detailSegment ? detailSegment : null
  const reportDetailId = activeTab === 'reports' && detailSegment ? detailSegment : null
  const [scannerStatus, setScannerStatus] = useState<ScannerStatus | null>(null)
  const [rateLimits, setRateLimits] = useState<RateLimitInfo | null>(null)
  const [instanceDropdownOpen, setInstanceDropdownOpen] = useState(false)
  const instanceDropdownRef = useRef<HTMLDivElement>(null)
  const [adminFlyoutOpen, setAdminFlyoutOpen] = useState(false)
  const [adminFlyoutPos, setAdminFlyoutPos] = useState<{ top: number; left: number } | null>(null)
  const adminButtonRef = useRef<HTMLButtonElement>(null)
  const adminPortalRef = useRef<HTMLDivElement>(null)
  const [navOpen, setNavOpen] = useState(false)

  const instanceHost = auth.instance_url
    ? new URL(auth.instance_url).hostname
    : auth.instance_url
  const instanceColor = auth.instance_url
    ? resolveInstanceColor(
        auth.instance_url,
        (auth.linked_instances ?? []).find(i => i.instance_url === auth.instance_url)?.color ?? null,
      )
    : null

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (instanceDropdownRef.current && !instanceDropdownRef.current.contains(e.target as Node))
        setInstanceDropdownOpen(false)
      if (
        adminButtonRef.current && !adminButtonRef.current.contains(e.target as Node) &&
        adminPortalRef.current && !adminPortalRef.current.contains(e.target as Node)
      )
        setAdminFlyoutOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const toggleAdminFlyout = () => {
    if (!adminFlyoutOpen && adminButtonRef.current) {
      const rect = adminButtonRef.current.getBoundingClientRect()
      // Clamp so the flyout never overflows the viewport — when the Admin
      // button is near the bottom (small screen / many sibling tabs), pin the
      // flyout's bottom edge instead of its top. ~44px per item + ~16px chrome.
      const estimatedHeight = (appTabs.length + 2) * 44 + 16
      const margin = 8
      const maxTop = window.innerHeight - estimatedHeight - margin
      const top = Math.max(margin, Math.min(rect.top, maxTop))
      setAdminFlyoutPos({ top, left: rect.right + 4 })
    }
    setAdminFlyoutOpen(o => !o)
  }

  useEffect(() => {
    const es = new EventSource('/api/scanner/stream')
    es.onmessage = (e: MessageEvent<string>) => {
      try {
        const d = JSON.parse(e.data) as { enabled: boolean; is_scanning: boolean }
        setScannerStatus({ enabled: d.enabled, is_scanning: d.is_scanning })
      } catch (err) {
        console.warn('Dashboard SSE: malformed event payload', err)
      }
    }
    return () => es.close()
  }, [])

  useEffect(() => {
    fetch('/api/rate-limits').then(r => r.ok ? r.json() : null).then(d => d && setRateLimits(d))
    return onRateLimitUpdate(setRateLimits)
  }, [])

  const isCurrentAuthedHost = isAppRoute || !segments[0] || segments[0] === instanceHost || INSTANCE_TABS.some(t => t.id === segments[0])
  const showInstanceChrome = isCurrentAuthedHost && !!auth.instance_url && INSTANCE_TABS.some(t => t.id === activeTab) && !!instanceColor

  useEffect(() => {
    if (!instanceHost || !isCurrentAuthedHost) return
    if (!isAppRoute && segments[0] !== instanceHost) {
      const tab = INSTANCE_TABS.find(t => t.id === segments[0])?.id ?? activeTab
      navigate(`/${instanceHost}/${tab}`, { replace: true })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instanceHost, tabParam])

  const setActiveTab = (tab: string) => {
    if (instanceHost && INSTANCE_TABS.some(t => t.id === tab)) {
      navigate(`/${instanceHost}/${tab}`, { replace: false })
    } else {
      navigate(`/${tab}`, { replace: false })
    }
  }
  const selectTab = (tab: string) => { setActiveTab(tab); setNavOpen(false) }

  const handleLogout = async () => {
    await apiFetch('/auth/logout', { method: 'POST' })
    onLogout()
  }

  const handleSwitchInstance = async (inst: LinkedInstance) => {
    await apiFetch('/auth/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token_id: inst.token_id }),
    })
    if (!isAppRoute) {
      const newHost = new URL(inst.instance_url).hostname
      navigate(`/${newHost}/${activeTab}`, { replace: true })
    }
    onLogout()
  }

  const showAdmin = (auth.app_role === 'owner' || auth.app_role === 'admin') && appTabs.length > 0

  return (
    <div className="h-screen flex flex-col relative" style={{ backgroundColor: '#f3f4f6', isolation: 'isolate' }}>
      {extension?.backgroundImageUrl && (
        <div className="absolute inset-0 pointer-events-none" style={{ backgroundImage: `url('${extension.backgroundImageUrl}')`, backgroundRepeat: 'repeat', backgroundSize: '15%', filter: 'grayscale(100%)', opacity: 0.2, zIndex: -1 }} />
      )}
      {/* Header */}
      <header className="bg-white border-b border-gray-200 px-6 py-3 flex items-center justify-between flex-shrink-0">
        <button className="flex items-center gap-3 hover:opacity-70 transition-opacity" onClick={() => setActiveTab('bot_scanner')}>
          <span className="text-2xl">🪴</span>
          <div className="flex items-baseline gap-2">
            <h1 className="font-bold text-gray-900">Fediponics</h1>
            <p className="text-xs text-gray-400 font-normal">cultivate healthy communities</p>
          </div>
        </button>
        <div className="flex items-center gap-1">
          <button
            onClick={handleLogout}
            className="text-sm text-gray-500 hover:text-gray-800 px-3 py-1.5 rounded-lg hover:bg-gray-100 transition-colors"
          >
            Sign out
          </button>
          {isCurrentAuthedHost && <button
            className="md:hidden p-2 rounded-lg hover:bg-gray-100 transition-colors"
            onClick={() => setNavOpen(o => !o)}
          >
            <svg className="w-5 h-5 text-gray-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>}
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        {isCurrentAuthedHost && navOpen && <div className="fixed inset-0 bg-black/20 z-30 md:hidden" onClick={() => setNavOpen(false)} />}
        {/* Sidebar */}
        <nav className={`w-48 border-r border-gray-200 p-3 flex-col gap-1 overflow-y-auto z-40 ${isCurrentAuthedHost && navOpen ? 'flex fixed inset-y-0 left-0' : 'hidden'} ${!isCurrentAuthedHost ? '' : 'md:flex'} md:relative md:inset-auto md:z-10`} style={{ backgroundColor: 'rgba(255,255,255,0.85)' }}>
          {/* Instance switcher */}
          <div className="relative mb-1" ref={instanceDropdownRef}>
            <button
              onClick={() => setInstanceDropdownOpen(o => !o)}
              className="w-full px-3 py-2 rounded-lg bg-white/50 hover:bg-white/80 hover:shadow text-left flex items-center justify-between gap-2 group transition-all"
              style={instanceColor ? { boxShadow: `inset 0 0 0 2px ${instanceColor}` } : undefined}
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-gray-900 leading-tight truncate">{instanceHost}</p>
                {auth.username && <p className="text-xs text-gray-400 truncate">@{auth.username}</p>}
              </div>
              <svg className={`w-3 h-3 text-gray-400 flex-shrink-0 transition-transform ${instanceDropdownOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {instanceDropdownOpen && (
              <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-gray-200 rounded-xl shadow-lg z-50 overflow-hidden">
                {(auth.linked_instances ?? []).map(inst => {
                  const isActive = inst.instance_url === auth.instance_url
                  return (
                    <button
                      key={inst.token_id}
                      onClick={() => { if (!isActive) handleSwitchInstance(inst); setInstanceDropdownOpen(false) }}
                      className={`w-full flex items-center gap-2 px-3 py-2 text-xs text-left transition-colors ${isActive ? 'bg-indigo-50 text-indigo-700 cursor-default' : 'text-gray-600 hover:bg-gray-50'}`}
                    >
                      <span className="truncate">{new URL(inst.instance_url).hostname}</span>
                      {isActive && <span className="ml-auto text-indigo-400">✓</span>}
                    </button>
                  )
                })}

                <div className="border-t border-gray-100">
                  <button
                    onClick={() => { setInstanceDropdownOpen(false); selectTab('settings') }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-xs text-gray-400 hover:text-gray-600 hover:bg-gray-50 text-left transition-colors"
                  >
                    <span>+</span> Add instance
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-gray-100 mt-1 mb-1" />
          <PermissionBadge scope={auth.scope ?? ''} onManage={() => selectTab('settings')} />
          {INSTANCE_TABS.map((tab) => (
            <div key={tab.id}>
              <NavButton tab={tab} active={activeTab === tab.id} onClick={() => selectTab(tab.id)} scannerStatus={scannerStatus} />
              {tab.id === 'scanner_actions' && activeTab === 'scanner_actions' && instanceHost && (
                <button
                  onClick={() => { navigate(`/${instanceHost}/scanner_actions/notifications`); setNavOpen(false) }}
                  className={`flex items-center gap-2 pl-9 pr-3 py-1.5 rounded-lg text-xs font-medium transition-all text-left w-full mt-0.5 ${
                    scannerActionsNotifications ? 'bg-indigo-50/90 text-indigo-700' : 'bg-white/30 text-gray-500 hover:bg-white/70 hover:text-gray-800'
                  }`}
                >
                  <span>🔔</span>
                  <span>Notifications</span>
                </button>
              )}
            </div>
          ))}
          <a
            href={`${auth.instance_url}/admin/disputes/appeals`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-all text-left bg-white/50 text-gray-600 hover:bg-white/80 hover:text-gray-900 hover:shadow"
          >
            <span>⚖️</span>
            Appeals ↗
          </a>

          {showAdmin && (
            <div className="mt-3 pt-3 border-t border-gray-100">
              <button
                ref={adminButtonRef}
                onClick={toggleAdminFlyout}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-all text-left w-full ${
                  appTabs.some(t => t.id === activeTab) ? 'bg-indigo-50/90 text-indigo-700' : 'bg-white/50 text-gray-600 hover:bg-white/80 hover:text-gray-900 hover:shadow'
                }`}
              >
                <span>🔧</span>
                <span className="flex-1">Admin</span>
                <svg className={`w-3 h-3 flex-shrink-0 transition-transform ${adminFlyoutOpen ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                </svg>
              </button>
              {adminFlyoutOpen && adminFlyoutPos && createPortal(
                <div
                  ref={adminPortalRef}
                  style={{ position: 'fixed', top: adminFlyoutPos.top, left: adminFlyoutPos.left, maxHeight: 'calc(100vh - 16px)' }}
                  className="w-44 bg-white border border-gray-200 rounded-xl shadow-lg z-[9999] overflow-y-auto py-1"
                >
                  {appTabs.map(tab => (
                    <button
                      key={tab.id}
                      onClick={() => { selectTab(tab.id); setAdminFlyoutOpen(false) }}
                      className={`w-full flex items-center gap-2 px-3 py-2 text-sm text-left transition-colors ${
                        activeTab === tab.id ? 'bg-indigo-50 text-indigo-700' : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                      }`}
                    >
                      <span>{tab.icon}</span>
                      <span>{tab.label}</span>
                    </button>
                  ))}
                  {extension?.adminLinks && (
                    <div className="border-t border-gray-100 mt-1 pt-1" onClick={() => setAdminFlyoutOpen(false)}>
                      {extension.adminLinks}
                    </div>
                  )}
                </div>,
                document.body
              )}
            </div>
          )}
          <div className="mt-auto pt-3 border-t border-gray-100 flex flex-col gap-1">
            {footerTabs.map(tab => (
              <NavButton key={tab.id} tab={tab} active={activeTab === tab.id} onClick={() => selectTab(tab.id)} scannerStatus={scannerStatus} small />
            ))}
            <NavButton tab={SETTINGS_TAB} active={activeTab === 'settings'} onClick={() => selectTab('settings')} scannerStatus={scannerStatus} small />
            {extension?.footerLinks && (
              <div className="flex gap-3 px-3 py-1 justify-center">
                {extension.footerLinks}
              </div>
            )}
            {rateLimits && (
              <a href="https://docs.joinmastodon.org/api/rate-limits/" target="_blank" rel="noopener noreferrer" className="px-3 pt-1 pb-1 relative group block cursor-pointer">
                <div className="h-1 bg-gray-300 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      rateLimits.remaining < 50 ? 'bg-red-500' : rateLimits.remaining < 150 ? 'bg-amber-400' : 'bg-gray-500'
                    }`}
                    style={{ width: `${((rateLimits.limit - rateLimits.remaining) / rateLimits.limit) * 100}%` }}
                  />
                </div>
                <p className="text-xs text-gray-500 mt-0.5">
                  {rateLimits.limit - rateLimits.remaining}/{rateLimits.limit} · {formatReset(rateLimits.reset)}
                </p>
                <div className="absolute bottom-full left-0 right-0 mb-1 hidden group-hover:block pointer-events-none">
                  <div className="mx-3 bg-gray-800 text-white text-xs rounded-lg px-2.5 py-2 leading-snug">
                    Mastodon API requests used this window. Authenticated requests are throttled
                    per token (300/5 min) and per account (1500/5 min); headers reflect whichever
                    limit is closest.
                  </div>
                </div>
              </a>
            )}
          </div>
        </nav>

        {/* Content */}
        <main className="flex-1 overflow-y-auto p-6">
          <InstanceChrome
            active={showInstanceChrome}
            color={instanceColor}
            host={instanceHost ?? null}
          >
          {!isCurrentAuthedHost && (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <p className="text-4xl mb-4">404</p>
              <p className="text-gray-500 mb-6">Instance <span className="font-mono text-gray-700">{segments[0]}</span> not found.</p>
              <button onClick={() => setActiveTab('bot_scanner')} className="text-sm text-indigo-600 hover:underline">Go home</button>
            </div>
          )}
          {isCurrentAuthedHost && activeTab === 'accounts' && (accountDetailId ? <AccountDetailTab accountId={accountDetailId} instanceUrl={auth.instance_url ?? ''} /> : <AccountsTab key={auth.instance_url} instanceUrl={auth.instance_url ?? ''} />)}
          {isCurrentAuthedHost && activeTab === 'reports' && (reportDetailId ? <ReportDetailTab reportId={reportDetailId} instanceUrl={auth.instance_url ?? ''} /> : <ReportsTab key={auth.instance_url} instanceUrl={auth.instance_url ?? ''} />)}
          {isCurrentAuthedHost && activeTab === 'federation' && <FederationTab key={auth.instance_url} />}
          {isCurrentAuthedHost && activeTab === 'email_domain_blocks' && <EmailDomainBlocksTab key={auth.instance_url} />}
          {isCurrentAuthedHost && activeTab === 'ip_blocks' && <IpBlocksTab key={auth.instance_url} />}
          {isCurrentAuthedHost && activeTab === 'bot_scanner' && (
            botScannerApiAccess
              ? <BotScannerApiAccessTab key={auth.instance_url} instanceUrl={auth.instance_url ?? ''} />
              : <BotScannerTab key={auth.instance_url} instanceUrl={auth.instance_url ?? ''} appRole={auth.app_role ?? 'user'} />
          )}
          {isCurrentAuthedHost && activeTab === 'settings' && <SettingsTab key={auth.instance_url} appRole={auth.app_role ?? 'user'} currentInstanceUrl={auth.instance_url ?? ''} linkedInstances={auth.linked_instances ?? []} scope={auth.scope ?? ''} onLogout={onLogout} onSwitch={handleSwitchInstance} onColorChange={onInstanceColorChange} />}
          {isCurrentAuthedHost && activeTab === 'review_log' && <ReviewLogTab key={auth.instance_url} instanceUrl={auth.instance_url ?? ''} />}
          {isCurrentAuthedHost && activeTab === 'scanner_actions' && (
            scannerActionsNotifications
              ? <NotificationsTab key={auth.instance_url} />
              : <ScannerActionsTab key={auth.instance_url} />
          )}
          {isCurrentAuthedHost && activeTab === 'scanner_stats' && <ScannerStatsTab key={auth.instance_url} />}
          {isCurrentAuthedHost && !CORE_RENDERED_IDS.has(activeTab) && extension?.renderAppTab?.(
            { activeTab, detailSegment: detailSegment || undefined, thirdSegment: thirdSegment || undefined, auth }
          )}
          </InstanceChrome>
        </main>
      </div>
    </div>
  )
}
