import React, { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import type { AuthStatus } from '../auth-types.ts'
import { PermissionBadge } from './PermissionBadge.tsx'
import AccountSidebarInfo from 'saas_else_core/components/AccountSidebarInfo'
import AdminLinks from 'saas_else_core/components/AdminLinks'
import FooterLinks from 'saas_else_core/components/FooterLinks'
import type { DashboardTabDef } from '../lib/appTabs.tsx'
import { resolveSection } from '../lib/tabSections.ts'
import type { TabBadge } from '../lib/useTabBadges.ts'


export interface ScannerStatus { enabled: boolean; is_scanning: boolean }
export interface RateLimitInfo { limit: number; remaining: number; reset: string }

const BADGE_TONES: Record<string, string> = {
  review_log: 'bg-yellow-100 text-yellow-700',
  reports: 'bg-red-100 text-red-700',
  timeline_scan: 'bg-yellow-100 text-yellow-700',
}

const NEUTRAL_BADGE = 'bg-gray-200/80 text-gray-700'

// With a badge, a tab's on/off status tints the badge instead of adding a dot.
function badgeTone(tabId: string, status: 'on' | 'off' | null | undefined): string {
  if (status === 'off') return NEUTRAL_BADGE
  return BADGE_TONES[tabId] ?? (status === 'on' ? 'bg-green-100 text-green-700' : NEUTRAL_BADGE)
}

function StatusDot({ on }: { on: boolean }) {
  return <span className={`inline-flex rounded-full h-2 w-2 ${on ? 'bg-green-500' : 'bg-gray-300'}`} />
}

const subNavClass = (active: boolean) => `flex items-center gap-2 pl-9 pr-3 py-1.5 rounded-lg text-xs font-medium transition-all text-left w-full mt-0.5 ${
  active ? 'bg-indigo-50/90 text-indigo-700' : 'bg-white/30 text-gray-500 hover:bg-white/70 hover:text-gray-800'
}`

// An indented entry under an open tab: a child tab or one of its sections.
function SubNavButton({ item, active, onClick }: { item: { label: string; icon: string }; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-current={active ? 'page' : undefined} className={subNavClass(active)}>
      <span>{item.icon}</span>
      <span>{item.label}</span>
    </button>
  )
}

function NavButton({ tab, active, onClick, scannerStatus, small, badge, status }: {
  tab: DashboardTabDef
  active: boolean
  onClick: () => void
  scannerStatus: ScannerStatus | null
  small?: boolean
  badge?: TabBadge
  status?: 'on' | 'off' | null
}) {
  return (
    <button
      onClick={onClick}
      className={`relative flex items-center gap-2 px-3 rounded-lg font-medium transition-all text-left w-full ${
        small ? 'py-1.5 text-xs' : 'py-2 text-sm gap-2.5'
      } ${
        active ? 'bg-indigo-50/90 text-indigo-700' : 'bg-white/50 text-gray-600 hover:bg-white/80 hover:text-gray-900 hover:shadow'
      }`}
    >
      <span>{tab.icon}</span>
      {/* With a badge, the label keeps clear of it, cut short rather than covered if it can't fit. */}
      <span className={`flex-1 min-w-0 whitespace-nowrap ${badge ? 'truncate pr-6' : ''}`}>{tab.label}</span>
      {/* Keyed on pulse so the pop replays each time the underlying list changes.
          Floats into the button's right padding so a long label stays on one line. */}
      {badge && (
        <span key={badge.pulse} title={status ? `Turned ${status}` : undefined} className={`absolute right-1 top-1/2 -translate-y-1/2 min-w-[1.25rem] px-1.5 py-0.5 rounded-full text-xs font-semibold text-center tabular-nums ${badge.pulse > 0 ? 'motion-safe:animate-badge-pop' : ''} ${badgeTone(tab.id, status)}`}>
          {badge.label}
        </span>
      )}
      {tab.id === 'bot_scanner' && scannerStatus && (
        scannerStatus.is_scanning ? (
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500" />
          </span>
        ) : <StatusDot on={scannerStatus.enabled} />
      )}
      {status && !badge && <StatusDot on={status === 'on'} />}
    </button>
  )
}

function formatReset(reset: string): string {
  const diff = Math.max(0, Math.floor((new Date(reset).getTime() - Date.now()) / 1000))
  if (diff < 60) return `in ${diff}s`
  const m = Math.floor(diff / 60)
  const s = diff % 60
  return `in ${m}m ${s}s`
}

interface DashboardSidebarProps {
  auth: AuthStatus
  activeTab: string
  // The open tab's section, from the URL (see DashboardTabDef.sections).
  activeSection?: string
  scannerStatus: ScannerStatus | null
  rateLimits: RateLimitInfo | null
  instanceTabs: DashboardTabDef[]
  accountTab: DashboardTabDef
  footerTabs: DashboardTabDef[]
  appTabs: DashboardTabDef[]
  showAdmin: boolean
  onLogout: () => void
  onSelectTab: (tab: string) => void
  isCurrentAuthedHost: boolean
  navOpen: boolean
  onCloseNav: () => void
  onHello?: (e: React.MouseEvent<HTMLElement>) => void
  // Count shown beside an instance tab, keyed by tab id.
  tabBadges?: Record<string, TabBadge>
}

export default function DashboardSidebar({
  auth, activeTab, activeSection, scannerStatus, rateLimits, instanceTabs, accountTab, footerTabs, appTabs,
  showAdmin, onLogout, tabBadges,
  onSelectTab, isCurrentAuthedHost, navOpen, onCloseNav, onHello,
}: DashboardSidebarProps) {
  const [adminFlyoutOpen, setAdminFlyoutOpen] = useState(false)
  const [adminFlyoutPos, setAdminFlyoutPos] = useState<{ top: number; left: number } | null>(null)
  const adminButtonRef = useRef<HTMLButtonElement>(null)
  const adminPortalRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handler = (e: MouseEvent) => {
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
      setAdminFlyoutPos({ top: rect.top, left: rect.right + 4 })
    }
    setAdminFlyoutOpen(o => !o)
  }

  // Before paint, lift the flyout only as far as its measured height overflows
  // the viewport (Admin button near the bottom), so it stays beside the button.
  useLayoutEffect(() => {
    const el = adminPortalRef.current
    if (!adminFlyoutOpen || !el || !adminButtonRef.current) return
    const margin = 8
    const buttonTop = adminButtonRef.current.getBoundingClientRect().top
    const top = Math.max(margin, Math.min(buttonTop, window.innerHeight - el.offsetHeight - margin))
    setAdminFlyoutPos(p => (p && p.top !== top ? { ...p, top } : p))
  }, [adminFlyoutOpen])

  return (
    <>
      {isCurrentAuthedHost && navOpen && (
        <div className="fixed inset-0 bg-black/20 z-30 md:hidden" onClick={onCloseNav} />
      )}
      <nav
        className={`w-48 border-r border-gray-200 p-3 flex-col gap-1 overflow-y-auto z-40 ${isCurrentAuthedHost && navOpen ? 'flex fixed inset-y-0 left-0' : 'hidden'} ${!isCurrentAuthedHost ? '' : 'md:flex'} md:relative md:inset-auto md:z-10`}
        style={{ backgroundColor: 'rgba(255,255,255,0.85)' }}
      >
        <AccountSidebarInfo auth={auth} onSelectTab={onSelectTab} onLogout={onLogout} />

        <div className="border-t border-gray-100 mt-1 mb-1" />
        <PermissionBadge scope={auth.scope ?? ''} onManage={() => onSelectTab('settings')} />
        {instanceTabs
          .filter((tab) => !tab.parentId)
          .map((tab) => (
          <div key={tab.id}>
            <NavButton
              tab={tab} active={activeTab === tab.id} onClick={() => onSelectTab(tab.id)}
              scannerStatus={scannerStatus} badge={tabBadges?.[tab.id]} status={tab.status?.(auth)}
            />
            {/* Child tabs (parentId) only surface once you're inside the
                parent feature — indented and styled as a sub-page, not a
                permanent top-level destination, mirroring the Notifications
                sub-link above. */}
            {instanceTabs
              .filter((child) => child.parentId === tab.id && (activeTab === tab.id || activeTab === child.id))
              .map((child) => child.href ? (
                <a key={child.id} href={child.href(auth)} target="_blank" rel="noopener noreferrer" className={subNavClass(activeTab === child.id)}>
                  <span>{child.icon}</span>
                  <span>{child.label} ↗</span>
                </a>
              ) : (
                <SubNavButton key={child.id} item={child} active={activeTab === child.id} onClick={() => onSelectTab(child.id)} />
              ))}
            {activeTab === tab.id && tab.sections?.map((section, _, sections) => (
              <SubNavButton
                key={section.id} item={section} active={section.id === resolveSection(sections, activeSection)}
                onClick={() => onSelectTab(`${tab.id}/${section.id}`)}
              />
            ))}
          </div>
        ))}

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
              <svg className={`w-3 h-3 shrink-0 transition-transform ${adminFlyoutOpen ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            </button>
            {adminFlyoutOpen && adminFlyoutPos && createPortal(
              <div
                ref={adminPortalRef}
                style={{ position: 'fixed', top: adminFlyoutPos.top, left: adminFlyoutPos.left, maxHeight: 'calc(100vh - 16px)' }}
                className="w-44 bg-white border border-gray-200 rounded-xl shadow-lg z-[9999] overflow-y-auto py-1"
              >
                {/* Child tabs (parentId) are reached through their parent's page,
                    so they stay out of the list — but the parent still reads as
                    active while one of them is open. */}
                {appTabs.filter(tab => !tab.parentId).map(tab => {
                  const active = activeTab === tab.id || appTabs.some(c => c.parentId === tab.id && c.id === activeTab)
                  return (
                    <button
                      key={tab.id}
                      onClick={() => { onSelectTab(tab.id); setAdminFlyoutOpen(false) }}
                      className={`w-full flex items-center gap-2 px-3 py-2 text-sm text-left transition-colors ${
                        active ? 'bg-indigo-50 text-indigo-700' : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                      }`}
                    >
                      <span>{tab.icon}</span>
                      <span>{tab.label}</span>
                    </button>
                  )
                })}
                <AdminLinks onClose={() => setAdminFlyoutOpen(false)} />
              </div>,
              document.body
            )}
          </div>
        )}

        <div className="mt-auto pt-3 border-t border-gray-100 flex flex-col gap-1">
          {footerTabs.map(tab => (
            <NavButton
              key={tab.id} tab={tab} active={activeTab === tab.id} onClick={() => onSelectTab(tab.id)}
              scannerStatus={scannerStatus} status={tab.status?.(auth)} small
            />
          ))}
          <NavButton
            tab={accountTab} active={activeTab === accountTab.id} onClick={() => onSelectTab(accountTab.id)}
            scannerStatus={scannerStatus} small
          />
          <FooterLinks onHello={onHello} />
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
    </>
  )
}
