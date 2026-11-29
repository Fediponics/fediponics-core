import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { apiFetch, onRateLimitUpdate, recheckSession } from '../lib/api.ts'
import { parseSseEvent } from '../lib/sseEvent.ts'
import { useEffect, useRef, useState } from 'react'
import { useHelloEmoji } from 'saas_else_core/lib/useHelloEmoji'
import { DASHBOARD_ROOT_ID } from '../lib/dashboardRoot.ts'
import { AuthStatus } from '../auth-types.ts'
import { isAdminOrOwner } from '../lib/appRole.ts'
import { resolveInstanceColor } from '../lib/instanceColors.ts'
import BackgroundDecoration from 'saas_else_core/components/BackgroundDecoration'
import type { DashboardTabDef } from '../lib/appTabs.tsx'
import { BLOCK_SECTIONS } from '../lib/blockSections.ts'
import { appTabs as SAAS_APP_TABS, footerTabs as SAAS_FOOTER_TABS } from 'saas_else_core/lib/appTabs'
import DashboardHeader from '../components/DashboardHeader.tsx'
import DashboardSidebar, { type ScannerStatus, type RateLimitInfo } from '../components/DashboardSidebar.tsx'
import DashboardContent from '../components/DashboardContent.tsx'
import { refreshTabBadges, useTabBadges } from '../lib/useTabBadges.ts'

export interface DashboardRenderProps {
  auth: AuthStatus
  onLogout: () => void
  onRefresh: () => void
}

const INSTANCE_TABS: DashboardTabDef[] = [
  { id: 'overview', label: 'Overview', icon: '🏠' },
  { id: 'bot_scanner', label: 'Bot Scanner', icon: '🤖' },
  { id: 'review_log', label: 'Review Log', icon: '🔍' },
  { id: 'scanner_actions', label: 'Action Log', icon: '📋' },
  { id: 'scanner_stats', label: 'Stats', icon: '📈' },
  { id: 'onboarding', label: 'Onboarding', icon: '👋' },
  { id: 'onboarding_activity', label: 'Activity', icon: '📬', parentId: 'onboarding' },
  // Experimental: only where the instance has access (see hasTimelineScanAccess).
  {
    id: 'timeline_scan', label: 'Timeline Scan', icon: '📡',
    visible: (auth) => auth.timeline_scan === true,
    status: (auth) => (auth.timeline_scan_active ? 'on' : 'off'),
  },
  { id: 'accounts', label: 'Accounts', icon: '👤' },
  { id: 'warning_presets', label: 'Warning Presets', icon: '📝', parentId: 'accounts' },
  { id: 'blocks', label: 'Blocks', icon: '🛡️', sections: BLOCK_SECTIONS },
  { id: 'reports', label: 'Reports', icon: '🚩' },
  // Shown only under an open Reports tab, on purpose, like the other child tabs.
  { id: 'appeals', label: 'Appeals', icon: '⚖️', parentId: 'reports', href: (auth) => `${auth.instance_url}/admin/disputes/appeals` },
  { id: 'settings', label: 'Settings', icon: '⚙️', availableWhenInactive: true },
]

const OLD_BLOCK_TABS = new Map([['federation', 'domains'], ['email_domain_blocks', 'email'], ['ip_blocks', 'ip']])

// Settings that follow the person, not the instance.
const ACCOUNT_TAB: DashboardTabDef = { id: 'account', label: 'Account', icon: '👤' }

const CORE_APP_TABS: DashboardTabDef[] = [
  { id: 'app_settings', label: 'App Settings', icon: '⚙️' },
  { id: 'app_users', label: 'App Users', icon: '🔑' },
  { id: 'app_stats', label: 'Stats', icon: '📊' },
  { id: 'cache', label: 'Cache', icon: '🗄️' },
]

export default function Dashboard({ auth, onLogout, onRefresh }: DashboardRenderProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const { '*': tabParam } = useParams()
  const { onHello, handleSseMessage } = useHelloEmoji()

  const isVisible = (t: DashboardTabDef) => !t.visible || t.visible(auth)
  const instanceTabs = INSTANCE_TABS.filter(isVisible)
  const appTabs = [...CORE_APP_TABS, ...SAAS_APP_TABS].filter(isVisible)
  const footerTabs = SAAS_FOOTER_TABS.filter(isVisible)
  // External links have no route of their own.
  const allTabs: DashboardTabDef[] = [...instanceTabs, ...appTabs, ACCOUNT_TAB, ...footerTabs].filter(t => !t.href)
  const APP_ROUTE_IDS = new Set<string>([...appTabs.map(t => t.id), ACCOUNT_TAB.id, ...footerTabs.map(t => t.id)])

  const segments = (tabParam ?? '').split('/')
  const isAppRoute = APP_ROUTE_IDS.has(segments[0])
  const tabSegment = isAppRoute ? segments[0] : (segments[1] || '')
  const detailSegment = isAppRoute ? segments[1] : segments[2]
  const thirdSegment = isAppRoute ? segments[2] : segments[3]
  const activeTab: string = (allTabs.find(t => t.id === tabSegment)?.id) ?? 'overview'
  const scannerActionsNotifications = activeTab === 'scanner_actions' && detailSegment === 'notifications'
  const accountDetailId = activeTab === 'accounts' && detailSegment ? detailSegment : null
  const reportDetailId = activeTab === 'reports' && detailSegment ? detailSegment : null
  // An inactive subscription 402s every instance tab, so hide them and send
  // the session to the tab that lets it subscribe.
  const inactiveHome = auth.subscription_active === false
    ? footerTabs.find(t => t.homeWhenInactive)?.id ?? null
    : null
  const locked = inactiveHome != null

  const [scannerStatus, setScannerStatus] = useState<ScannerStatus | null>(null)
  const [rateLimits, setRateLimits] = useState<RateLimitInfo | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const [ephemeralTokenMode, setEphemeralTokenMode] = useState(false)
  // Defaults true (conservative) until the first SSE message lands, so it
  // never understates what Sign out is about to do.
  const [tokenWillBeDeletedOnLogout, setTokenWillBeDeletedOnLogout] = useState(true)
  const [tokenKeptFor, setTokenKeptFor] = useState<string[]>([])
  const wasScanningRef = useRef(false)
  const tabBadges = useTabBadges({
    enabled: !locked,
    reportsEnabled: auth.entitlements?.reports !== false,
    timelineScanEnabled: auth.timeline_scan === true && auth.entitlements?.timelineScan !== false,
    instanceUrl: auth.instance_url ?? null,
  })

  const instanceHost = auth.instance_url ? new URL(auth.instance_url).hostname : auth.instance_url
  const instanceColor = auth.instance_url
    ? resolveInstanceColor(auth.instance_url, auth.instance_color ?? null)
    : null

  useEffect(() => {
    if (locked) return
    const es = new EventSource('/api/scanner/stream')
    es.onmessage = (e: MessageEvent<string>) => {
      const d = parseSseEvent(e.data)
      if (!d) { console.warn('Dashboard SSE: malformed event payload'); return }
      handleSseMessage?.(d)
      if (d._type === 'scanner_state' && typeof d.enabled === 'boolean') {
        setScannerStatus({ enabled: d.enabled, is_scanning: typeof d.is_scanning === 'boolean' ? d.is_scanning : false })
      }
      // Full and webhook scans both flip is_scanning off when done; recount then.
      if (d._type === 'scanner_state' && typeof d.is_scanning === 'boolean') {
        if (wasScanningRef.current && !d.is_scanning) refreshTabBadges()
        wasScanningRef.current = d.is_scanning
      }
      if (d._type === 'scanner_state' && typeof d.ephemeral_token_mode === 'boolean') {
        setEphemeralTokenMode(d.ephemeral_token_mode)
      }
      if (d._type === 'scanner_state' && typeof d.token_will_be_deleted_on_logout === 'boolean') {
        setTokenWillBeDeletedOnLogout(d.token_will_be_deleted_on_logout)
      }
      if (d._type === 'scanner_state' && Array.isArray(d.token_kept_for)) {
        setTokenKeptFor(d.token_kept_for.filter((x): x is string => typeof x === 'string'))
      }
    }
    // Closed for good (not reconnecting), as when the session has ended.
    es.onerror = () => { if (es.readyState === EventSource.CLOSED) recheckSession() }
    return () => es.close()
    // The server binds the stream to the session's instance when it opens, so reopen it on a switch.
  }, [handleSseMessage, locked, auth.instance_url])

  useEffect(() => {
    if (!locked) fetch('/api/rate-limits').then(r => r.ok ? r.json() : null).then(d => d && setRateLimits(d))
    return onRateLimitUpdate(setRateLimits)
  }, [locked, auth.instance_url])

  const isCurrentAuthedHost = isAppRoute || !segments[0] || segments[0] === instanceHost || instanceTabs.some(t => t.id === segments[0])
  const activeTabDef = allTabs.find(t => t.id === activeTab)
  const showInstanceChrome = isCurrentAuthedHost && !!auth.instance_url && !!instanceColor &&
    (instanceTabs.some(t => t.id === activeTab) || !!activeTabDef?.showInstanceChrome)

  // `tab` may name a section too, as 'blocks/ip'.
  const setActiveTab = (tab: string) => {
    if (instanceHost && instanceTabs.some(t => t.id === tab.split('/')[0])) {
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

  const showAdmin = isAdminOrOwner(auth.app_role) && appTabs.length > 0
  const sidebarInstanceTabs = locked ? instanceTabs.filter(t => t.availableWhenInactive) : instanceTabs

  // Settings moved under the instance; old /settings links still land there.
  if (segments[0] === 'settings') {
    return <Navigate to={instanceHost ? `/${instanceHost}/settings${location.hash}` : '/account'} replace />
  }
  // The block lists were separate tabs before Blocks grouped them.
  const oldBlocksSection = !isAppRoute && OLD_BLOCK_TABS.get(segments[1] ?? '')
  if (oldBlocksSection) {
    return <Navigate to={`/${segments[0]}/blocks/${oldBlocksSection}${location.search}${location.hash}`} replace />
  }
  if (locked && instanceTabs.some(t => t.id === activeTab && !t.availableWhenInactive)) {
    return <Navigate to={`/${inactiveHome}`} replace />
  }

  return (
    <div id={DASHBOARD_ROOT_ID} className="h-screen flex flex-col relative" style={{ backgroundColor: '#f3f4f6', isolation: 'isolate' }}>
      <BackgroundDecoration />
      <DashboardHeader
        onNavigateHome={() => (instanceHost ? selectTab('overview') : navigate('/'))}
        onLogout={handleLogout}
        isCurrentAuthedHost={isCurrentAuthedHost}
        onToggleNav={() => setNavOpen(o => !o)}
        ephemeralTokenMode={ephemeralTokenMode}
        tokenWillBeDeletedOnLogout={tokenWillBeDeletedOnLogout}
        tokenKeptFor={tokenKeptFor}
      />
      <div className="flex flex-1 min-h-0">
        <DashboardSidebar
          auth={auth}
          activeTab={activeTab}
          activeSection={detailSegment}
          scannerStatus={scannerStatus}
          rateLimits={rateLimits}
          instanceTabs={sidebarInstanceTabs}
          accountTab={ACCOUNT_TAB}
          footerTabs={footerTabs}
          appTabs={appTabs}
          showAdmin={showAdmin}
          onLogout={onLogout}
          onSelectTab={selectTab}
          isCurrentAuthedHost={isCurrentAuthedHost}
          navOpen={navOpen}
          onCloseNav={() => setNavOpen(false)}
          onHello={onHello}
          tabBadges={tabBadges}
        />
        <DashboardContent
          auth={auth}
          activeTab={activeTab}
          isCurrentAuthedHost={isCurrentAuthedHost}
          showInstanceChrome={showInstanceChrome}
          instanceColor={instanceColor}
          instanceHost={instanceHost}
          segments={segments}
          scannerActionsNotifications={scannerActionsNotifications}
          accountDetailId={accountDetailId}
          reportDetailId={reportDetailId}
          detailSegment={detailSegment || undefined}
          thirdSegment={thirdSegment || undefined}
          onSetActiveTab={setActiveTab}
          onLogout={onLogout}
          onRefresh={onRefresh}
        />
      </div>
    </div>
  )
}
