import type { AuthStatus } from '../auth-types.ts'

export interface DashboardTabDef {
  id: string
  label: string
  icon: string
  // Show the colored border + hostname badge (InstanceChrome) around this
  // tab's content even though it isn't one of the URL-nested INSTANCE_TABS —
  // for a tab whose content is instance-specific (e.g. SaaS billing status on
  // the Pricing tab) but that stays a flat top-level route.
  showInstanceChrome?: boolean
  // Hides this tab from the sidebar's normal nav list until its parent tab
  // (by id) is the active one — for a tab that's only relevant once you've
  // navigated into the feature it belongs to, rather than a permanent
  // top-level destination.
  parentId?: string
  // Where the dashboard sends a session whose subscription isn't active
  // (auth.subscription_active === false). Instance tabs are hidden until then.
  homeWhenInactive?: boolean
  // An instance tab that stays reachable then, e.g. Settings for exporting data.
  availableWhenInactive?: boolean
  // Hides the tab, and its route, unless this returns true for the session.
  visible?: (auth: AuthStatus) => boolean
  // A dot beside the tab, like the Bot Scanner's: green when 'on', grey when
  // 'off', none for null.
  status?: (auth: AuthStatus) => 'on' | 'off' | null
  // Parts of this tab's page at /{tab}/{section id}, listed under it in the
  // sidebar while it's open. The first is the default.
  sections?: readonly { id: string; label: string; icon: string }[]
  // An external link, opened in a new tab, rather than a dashboard route.
  href?: (auth: AuthStatus) => string
}

export interface RenderAppTabCtx {
  activeTab: string
  detailSegment: string | undefined
  thirdSegment: string | undefined
  auth: AuthStatus
}

// OSS defaults: no operator tabs, no-op renderer.
// The SaaS override (src/saas/client/lib/appTabs.tsx) supplies the real values.
export const appTabs: DashboardTabDef[] = []
export const footerTabs: DashboardTabDef[] = []
export function renderAppTab(_ctx: RenderAppTabCtx): null { return null }
