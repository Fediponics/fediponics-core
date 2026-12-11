import type { ReactNode } from 'react'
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

const CORE_RENDERED_IDS = new Set([
  'overview', 'bot_scanner', 'timeline_scan', 'onboarding', 'onboarding_activity', 'review_log', 'scanner_actions', 'scanner_stats', 'accounts', 'warning_presets', 'blocks',
  'reports', 'settings', 'account',
  'app_settings', 'app_users', 'app_stats', 'cache',
])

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
        {isCurrentAuthedHost && activeTab === 'overview' && (
          <OverviewTab
            instanceUrl={auth.instance_url ?? ''} viewer={auth.username ?? ''} reportsLocked={auth.entitlements?.reports === false}
          />
        )}
        {isCurrentAuthedHost && activeTab === 'accounts' && (accountDetailId ? <AccountDetailTab key={accountDetailId} accountId={accountDetailId} instanceUrl={auth.instance_url ?? ''} /> : <AccountsTab instanceUrl={auth.instance_url ?? ''} />)}
        {isCurrentAuthedHost && activeTab === 'reports' && (
          <GatedTab locked={auth.entitlements?.reports === false} feature="reports">
            {reportDetailId ? <ReportDetailTab reportId={reportDetailId} instanceUrl={auth.instance_url ?? ''} /> : <ReportsTab instanceUrl={auth.instance_url ?? ''} />}
          </GatedTab>
        )}
        {isCurrentAuthedHost && activeTab === 'warning_presets' && <WarningPresetsTab instanceUrl={auth.instance_url ?? ''} />}
        {isCurrentAuthedHost && activeTab === 'blocks' && instanceHost && <BlocksTab instanceHost={instanceHost} section={blockSection(detailSegment)} />}
        {isCurrentAuthedHost && activeTab === 'timeline_scan' && (
          <GatedTab locked={auth.entitlements?.timelineScan === false} feature="timeline_scan">
            <TimelineScanTab />
          </GatedTab>
        )}
        {isCurrentAuthedHost && activeTab === 'bot_scanner' && (
          <BotScannerTab instanceUrl={auth.instance_url ?? ''} appRole={auth.app_role ?? 'user'} currentUsername={auth.username ?? null} entitlements={auth.entitlements} />
        )}
        {isCurrentAuthedHost && activeTab === 'onboarding' && (
          <GatedTab locked={auth.entitlements?.onboarding === false} feature="onboarding">
            <OnboardingTab />
          </GatedTab>
        )}
        {isCurrentAuthedHost && activeTab === 'onboarding_activity' && (
          <GatedTab locked={auth.entitlements?.onboarding === false} feature="onboarding">
            <OnboardingActivityTab />
          </GatedTab>
        )}
        {isCurrentAuthedHost && activeTab === 'settings' && <SettingsTab auth={auth} onLogout={onLogout} onRefresh={onRefresh} />}
        {isCurrentAuthedHost && activeTab === 'account' && <AccountTab auth={auth} onLogout={onLogout} onRefresh={onRefresh} />}
        {isCurrentAuthedHost && activeTab === 'review_log' && <ReviewLogTab instanceUrl={auth.instance_url ?? ''} />}
        {isCurrentAuthedHost && activeTab === 'scanner_actions' && (
          scannerActionsNotifications
            ? auth.entitlements?.notifications === false
              ? (
                <>
                  {instanceHost && <ActionLogBackLink instanceHost={instanceHost} />}
                  <FeatureUpsell feature="notifications" />
                  <NotificationsTab instanceHost={instanceHost} locked />
                </>
              )
              : <NotificationsTab instanceHost={instanceHost} />
            : <ScannerActionsTab instanceHost={instanceHost} />
        )}
        {isCurrentAuthedHost && activeTab === 'scanner_stats' && (
          <GatedTab locked={auth.entitlements?.scannerStats === false} feature="scanner_stats">
            <ScannerStatsTab instanceHost={instanceHost} />
          </GatedTab>
        )}
        {isCurrentAuthedHost && activeTab === 'app_settings' && <AppSettingsTab myAppRole={auth.app_role ?? 'user'} />}
        {isCurrentAuthedHost && activeTab === 'app_users' && <AppUsersTab myAppRole={auth.app_role ?? 'user'} />}
        {isCurrentAuthedHost && activeTab === 'app_stats' && <AppStatsTab instanceHost={instanceHost} />}
        {isCurrentAuthedHost && activeTab === 'cache' && <CacheAdminTab detailSegment={detailSegment} />}
        {isCurrentAuthedHost && !CORE_RENDERED_IDS.has(activeTab) && renderAppTab(
          { activeTab, detailSegment, thirdSegment, auth }
        )}
      </InstanceChrome>
      <DashboardFooter />
    </main>
  )
}
