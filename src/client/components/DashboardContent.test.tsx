// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect } from 'react'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { AuthStatus } from '../auth-types.ts'

// Each stand-in records a mount, which is when a real page loads its data.
const mounts = vi.hoisted(() => ({ appTab: 0, banner: 0 }))
function Probe({ name }: { name: 'appTab' | 'banner' }) {
  useEffect(() => { mounts[name]++ }, [name])
  return null
}
vi.mock('saas_else_core/lib/appTabs', () => ({ renderAppTab: () => <Probe name="appTab" /> }))
vi.mock('saas_else_core/components/BillingBanner', () => ({ default: () => <Probe name="banner" /> }))
vi.mock('saas_else_core/components/DashboardNotices', () => ({ default: () => null }))
vi.mock('saas_else_core/components/TermsNoticeBanner', () => ({ default: () => null }))
vi.mock('saas_else_core/components/DashboardFooter', () => ({ default: () => null }))
vi.mock('saas_else_core/components/OverviewBillboard', () => ({ default: () => null }))
vi.mock('./timeline-scan/TimelineScanTab.tsx', () => ({ default: () => <p>timeline scan page</p> }))
vi.mock('saas_else_core/components/FeatureUpsell', () => ({ default: ({ feature }: { feature: string }) => <p>upsell:{feature}</p> }))

import DashboardContent, { CORE_TABS } from './DashboardContent.tsx'

const auth = (instance_url: string): AuthStatus =>
  ({ authenticated: true, instance_url, username: 'alice', scope: 'read', app_role: 'user' })

const content = (a: AuthStatus, activeTab = 'pricing') => (
  <MemoryRouter>
    <DashboardContent
      auth={a} activeTab={activeTab} isCurrentAuthedHost showInstanceChrome={false} instanceColor={null}
      instanceHost={new URL(a.instance_url!).hostname} segments={[]}
      scannerActionsNotifications={false} accountDetailId={null} reportDetailId={null}
      detailSegment={undefined} thirdSegment={undefined} onSetActiveTab={vi.fn()} onLogout={vi.fn()} onRefresh={vi.fn()}
    />
  </MemoryRouter>
)

describe('DashboardContent on an instance switch', () => {
  beforeEach(() => { mounts.appTab = 0; mounts.banner = 0 })

  it('remounts the page shown, so it loads the new instance\'s data (Pricing, Billing, …)', () => {
    const { rerender } = render(content(auth('https://a.social')))
    expect(mounts.appTab).toBe(1)

    rerender(content(auth('https://b.social')))

    expect(mounts.appTab).toBe(2)
  })

  it('remounts the banners above the page too', () => {
    const { rerender } = render(content(auth('https://a.social')))
    rerender(content(auth('https://b.social')))
    expect(mounts.banner).toBe(2)
  })

  it('leaves the page alone when nothing about the instance changed', () => {
    const { rerender } = render(content(auth('https://a.social')))
    rerender(content({ ...auth('https://a.social'), username: 'alice2' }))
    expect(mounts.appTab).toBe(1)
  })
})

describe('DashboardContent tab routing', () => {
  beforeEach(() => { mounts.appTab = 0 })

  it('renders exactly these tabs in core, leaving the rest to renderAppTab', () => {
    expect(Object.keys(CORE_TABS).sort()).toEqual([
      'account', 'accounts', 'app_settings', 'app_stats', 'app_users', 'blocks', 'bot_scanner', 'cache', 'onboarding',
      'onboarding_activity', 'overview', 'reports', 'review_log', 'scanner_actions', 'scanner_stats', 'settings',
      'timeline_scan', 'warning_presets',
    ])
  })

  // The tab id comes from the URL, so inherited object keys must not count as core tabs.
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('sends "%s" to renderAppTab', (tab) => {
    render(content(auth('https://a.social'), tab))
    expect(mounts.appTab).toBe(1)
  })

  it('remounts the page when the tab changes', () => {
    const { rerender } = render(content(auth('https://a.social'), 'pricing'))
    rerender(content(auth('https://a.social'), 'billing'))
    expect(mounts.appTab).toBe(2)
  })
})

describe('DashboardContent plan gates', () => {
  it('shows the upgrade page in place of Timeline Scan on a plan without it', () => {
    render(content({ ...auth('https://a.social'), entitlements: { timelineScan: false } as AuthStatus['entitlements'] }, 'timeline_scan'))
    expect(screen.getByText('upsell:timeline_scan')).toBeTruthy()
    expect(screen.queryByText('timeline scan page')).toBeNull()
  })

  it('shows Timeline Scan on a plan with it, and where there are no plans', () => {
    const { unmount } = render(content({ ...auth('https://a.social'), entitlements: { timelineScan: true } as AuthStatus['entitlements'] }, 'timeline_scan'))
    expect(screen.getByText('timeline scan page')).toBeTruthy()
    unmount()
    render(content(auth('https://a.social'), 'timeline_scan'))
    expect(screen.getByText('timeline scan page')).toBeTruthy()
  })
})
