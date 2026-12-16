import { Fragment, type ReactNode } from 'react'
import type { AuthStatus } from '../auth-types.ts'
import InstanceChrome from './InstanceChrome.tsx'
import AccountsTab from './AccountsTab.tsx'
import WarningPresetsTab from './WarningPresetsTab.tsx'
import ReportsTab from './ReportsTab.tsx'
import BlocksTab from './BlocksTab.tsx'
import { blockSection } from '../lib/blockSections.ts'
import BotScannerTab from './BotScannerTab.tsx'
import OnboardingTab from './OnboardingTab.tsx'
import OnboardingActivityTab from './OnboardingActivityTab.tsx'
import TimelineScanTab from './timeline-scan/TimelineScanTab.tsx'
import FeatureUpsell, { type UpsellFeature } from 'saas_else_core/components/FeatureUpsell'
import SettingsTab from 'saas_else_core/components/SettingsTab'
import AccountTab from 'saas_else_core/components/AccountTab'
import ScannerActionsTab from './ScannerActionsTab.tsx'
import NotificationsTab, { ActionLogBackLink } from './NotificationsTab.tsx'
import ScannerStatsTab from './ScannerStatsTab.tsx'
import AccountDetailTab from './AccountDetailTab.tsx'
import ReportDetailTab from './ReportDetailTab.tsx'
import ReviewLogTab from './ReviewLogTab.tsx'
import AppSettingsTab from 'saas_else_core/components/AppSettingsTab'
import AppUsersTab from 'saas_else_core/components/AppUsersTab'
import AppStatsTab from './AppStatsTab.tsx'
import CacheAdminTab from './CacheAdminTab.tsx'
import OverviewTab from './OverviewTab.tsx'
import OverviewBillboard from 'saas_else_core/components/OverviewBillboard'
import BillingBanner from 'saas_else_core/components/BillingBanner'
import TermsNoticeBanner from 'saas_else_core/components/TermsNoticeBanner'
import DashboardFooter from 'saas_else_core/components/DashboardFooter'
import DashboardNotices from 'saas_else_core/components/DashboardNotices'
import { renderAppTab } from 'saas_else_core/lib/appTabs'

// Shows real tab content, or the upsell, based on plan entitlement.
function GatedTab({ locked, feature, children }: { locked: boolean; feature: UpsellFeature; children: ReactNode }) {
  return locked ? <FeatureUpsell feature={feature} /> : children
}

interface TabContext {
  auth: AuthStatus
  instanceUrl: string
  instanceHost: string | undefined
  scannerActionsNotifications: boolean
  accountDetailId: string | null
  reportDetailId: string | null
  detailSegment: string | undefined
  onLogout: () => void
  onRefresh: () => void
}

function scannerActionsPage({ auth, instanceHost, scannerActionsNotifications }: TabContext): ReactNode {
  if (!scannerActionsNotifications) return <ScannerActionsTab instanceHost={instanceHost} />
  if (auth.entitlements?.notifications !== false) return <NotificationsTab instanceHost={instanceHost} />
  return (
    <>
      {instanceHost && <ActionLogBackLink instanceHost={instanceHost} />}
      <FeatureUpsell feature="notifications" />
      <NotificationsTab instanceHost={instanceHost} locked />
    </>
  )
}

// The pages core renders, by tab id; any other id goes to renderAppTab.
export const CORE_TABS: Record<string, (ctx: TabContext) => ReactNode> = {
  overview: ({ auth, instanceUrl }) => (
    <OverviewTab instanceUrl={instanceUrl} viewer={auth.username ?? ''} reportsLocked={auth.entitlements?.reports === false} />
  ),
  accounts: ({ accountDetailId, instanceUrl }) => (accountDetailId
    ? <AccountDetailTab key={accountDetailId} accountId={accountDetailId} instanceUrl={instanceUrl} />
    : <AccountsTab instanceUrl={instanceUrl} />),
  reports: ({ auth, reportDetailId, instanceUrl }) => (
    <GatedTab locked={auth.entitlements?.reports === false} feature="reports">
      {reportDetailId ? <ReportDetailTab reportId={reportDetailId} instanceUrl={instanceUrl} /> : <ReportsTab instanceUrl={instanceUrl} />}
    </GatedTab>
  ),
  warning_presets: ({ instanceUrl }) => <WarningPresetsTab instanceUrl={instanceUrl} />,
  blocks: ({ instanceHost, detailSegment }) => instanceHost && <BlocksTab instanceHost={instanceHost} section={blockSection(detailSegment)} />,
  timeline_scan: ({ auth }) => (
    <GatedTab locked={auth.entitlements?.timelineScan === false} feature="timeline_scan">
      <TimelineScanTab />
    </GatedTab>
  ),
  bot_scanner: ({ auth, instanceUrl }) => (
    <BotScannerTab instanceUrl={instanceUrl} appRole={auth.app_role ?? 'user'} currentUsername={auth.username ?? null} entitlements={auth.entitlements} />
  ),
  onboarding: ({ auth }) => (
    <GatedTab locked={auth.entitlements?.onboarding === false} feature="onboarding">
      <OnboardingTab />
    </GatedTab>
  ),
  onboarding_activity: ({ auth }) => (
    <GatedTab locked={auth.entitlements?.onboarding === false} feature="onboarding">
      <OnboardingActivityTab />
    </GatedTab>
  ),
  settings: ({ auth, onLogout, onRefresh }) => <SettingsTab auth={auth} onLogout={onLogout} onRefresh={onRefresh} />,
  account: ({ auth, onLogout, onRefresh }) => <AccountTab auth={auth} onLogout={onLogout} onRefresh={onRefresh} />,
  review_log: ({ instanceUrl }) => <ReviewLogTab instanceUrl={instanceUrl} />,
  scanner_actions: scannerActionsPage,
  scanner_stats: ({ auth, instanceHost }) => (
    <GatedTab locked={auth.entitlements?.scannerStats === false} feature="scanner_stats">
      <ScannerStatsTab instanceHost={instanceHost} />
    </GatedTab>
  ),
  app_settings: ({ auth }) => <AppSettingsTab myAppRole={auth.app_role ?? 'user'} />,
  app_users: ({ auth }) => <AppUsersTab myAppRole={auth.app_role ?? 'user'} />,
  app_stats: ({ instanceHost }) => <AppStatsTab instanceHost={instanceHost} />,
  cache: ({ detailSegment }) => <CacheAdminTab detailSegment={detailSegment} />,
}

interface DashboardContentProps {
  auth: AuthStatus
  activeTab: string
  isCurrentAuthedHost: boolean
  showInstanceChrome: boolean
  instanceColor: string | null
  instanceHost: string | undefined
  segments: string[]
  scannerActionsNotifications: boolean
  accountDetailId: string | null
  reportDetailId: string | null
  detailSegment: string | undefined
  thirdSegment: string | undefined
  onSetActiveTab: (tab: string) => void
  onLogout: () => void
  onRefresh: () => void
}

export default function DashboardContent({
  auth, activeTab, isCurrentAuthedHost, showInstanceChrome, instanceColor, instanceHost,
  segments, scannerActionsNotifications, accountDetailId, reportDetailId,
  detailSegment, thirdSegment, onSetActiveTab, onLogout, onRefresh,
}: DashboardContentProps) {
  return (
    // Keyed so every page and banner remounts, reloading its data, when the user switches instance.
    <main key={auth.instance_url ?? ''} className="flex-1 overflow-y-auto sm:p-6">
      {isCurrentAuthedHost && <DashboardNotices />}
      {isCurrentAuthedHost && <TermsNoticeBanner />}
      {isCurrentAuthedHost && <BillingBanner activeTab={activeTab} />}
      {isCurrentAuthedHost && activeTab === 'overview' && <OverviewBillboard auth={auth} />}
      <InstanceChrome active={showInstanceChrome} color={instanceColor} host={instanceHost ?? null}>
        {!isCurrentAuthedHost && (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <p className="text-4xl mb-4">404</p>
            <p className="text-gray-500 mb-6">Instance <span className="font-mono text-gray-700">{segments[0]}</span> not found.</p>
            <button onClick={() => onSetActiveTab('overview')} className="text-sm text-indigo-600 hover:underline">Go home</button>
          </div>
        )}
        {/* Keyed by tab, so switching tabs remounts the page as it did when each had its own slot. */}
        {isCurrentAuthedHost && (
          <Fragment key={activeTab}>
            {Object.prototype.hasOwnProperty.call(CORE_TABS, activeTab)
              ? CORE_TABS[activeTab]({
                auth, instanceUrl: auth.instance_url ?? '', instanceHost, scannerActionsNotifications,
                accountDetailId, reportDetailId, detailSegment, onLogout, onRefresh,
              })
              : renderAppTab({ activeTab, detailSegment, thirdSegment, auth })}
          </Fragment>
        )}
      </InstanceChrome>
      <DashboardFooter />
    </main>
  )
}
