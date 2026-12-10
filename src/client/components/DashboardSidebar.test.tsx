// @vitest-environment jsdom
import type { ComponentProps } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import DashboardSidebar from './DashboardSidebar.tsx'
import type { AuthStatus } from '../auth-types.ts'
import type { DashboardTabDef } from '../lib/appTabs.tsx'

function auth(overrides: Partial<AuthStatus> = {}): AuthStatus {
  return { authenticated: true, instance_url: 'https://mastodon.example', username: 'alice', scope: 'read', app_role: 'user', ...overrides }
}

function tab(id: string, label = id, icon = '🔧', parentId?: string): DashboardTabDef {
  return { id, label, icon, ...(parentId ? { parentId } : {}) }
}

const accountTab = tab('account', 'Account', '👤')

function renderSidebar(props: Partial<ComponentProps<typeof DashboardSidebar>> = {}) {
  return render(sidebarElement(props))
}

function sidebarElement(props: Partial<ComponentProps<typeof DashboardSidebar>> = {}) {
  return (
    <MemoryRouter>
      <DashboardSidebar
        auth={auth()}
        activeTab="bot_scanner"
        scannerStatus={null}
        rateLimits={null}
        instanceTabs={[tab('bot_scanner', 'Bot Scanner', '🤖')]}
        accountTab={accountTab}
        footerTabs={[]}
        appTabs={[]}
        showAdmin={false}
        onLogout={vi.fn()}
        onSelectTab={vi.fn()}
        isCurrentAuthedHost={true}
        navOpen={false}
        onCloseNav={vi.fn()}
        {...props}
      />
    </MemoryRouter>
  )
}

describe('DashboardSidebar — tab sections', () => {
  const blocks: DashboardTabDef = {
    id: 'blocks', label: 'Blocks', icon: '🛡️',
    sections: [{ id: 'domains', label: 'Domains', icon: '🔗' }, { id: 'ip', label: 'IP addresses', icon: '🌐' }],
  }

  it('lists sections only while their tab is open, marking the current one', () => {
    renderSidebar({ instanceTabs: [blocks], activeTab: 'blocks', activeSection: 'ip' })
    expect(screen.getByText('IP addresses').closest('button')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByText('Domains').closest('button')).not.toHaveAttribute('aria-current')
  })

  it('marks the first section current when the URL names none', () => {
    renderSidebar({ instanceTabs: [blocks], activeTab: 'blocks' })
    expect(screen.getByText('Domains').closest('button')).toHaveAttribute('aria-current', 'page')
  })

  it('hides sections while another tab is open', () => {
    renderSidebar({ instanceTabs: [tab('bot_scanner', 'Bot Scanner', '🤖'), blocks] })
    expect(screen.queryByText('Domains')).not.toBeInTheDocument()
  })

  it('selects a section by tab and section id', async () => {
    const onSelectTab = vi.fn()
    renderSidebar({ instanceTabs: [blocks], activeTab: 'blocks', onSelectTab })
    await userEvent.click(screen.getByText('IP addresses'))
    expect(onSelectTab).toHaveBeenCalledWith('blocks/ip')
  })
})

describe('DashboardSidebar — instance tabs', () => {
  it('renders instance tabs and highlights the active one', () => {
    renderSidebar({ instanceTabs: [tab('bot_scanner', 'Bot Scanner', '🤖'), tab('reports', 'Reports', '🚩')] })
    expect(screen.getByText('Bot Scanner').closest('button')).toHaveClass('bg-indigo-50/90')
    expect(screen.getByText('Reports').closest('button')).not.toHaveClass('bg-indigo-50/90')
  })

  it('calls onSelectTab when a tab is clicked', async () => {
    const onSelectTab = vi.fn()
    renderSidebar({ instanceTabs: [tab('reports', 'Reports', '🚩')], onSelectTab })
    await userEvent.click(screen.getByText('Reports'))
    expect(onSelectTab).toHaveBeenCalledWith('reports')
  })

  it('shows the scanner status dot on the bot_scanner tab', () => {
    renderSidebar({
      instanceTabs: [tab('bot_scanner', 'Bot Scanner', '🤖')],
      scannerStatus: { enabled: true, is_scanning: false },
    })
    const dot = screen.getByText('Bot Scanner').closest('button')!.querySelector('.bg-green-500')
    expect(dot).toBeInTheDocument()
  })

  it('hides a tab with a parentId when neither it nor its parent is active', () => {
    renderSidebar({
      activeTab: 'reports',
      instanceTabs: [
        tab('onboarding', 'Onboarding', '👋'),
        tab('onboarding_activity', 'Onboarding Activity', '📬', 'onboarding'),
        tab('reports', 'Reports', '🚩'),
      ],
    })
    expect(screen.queryByText('Onboarding Activity')).not.toBeInTheDocument()
    expect(screen.getByText('Onboarding')).toBeInTheDocument()
  })

  it('shows a tab with a parentId when its parent is the active tab', () => {
    renderSidebar({
      activeTab: 'onboarding',
      instanceTabs: [
        tab('onboarding', 'Onboarding', '👋'),
        tab('onboarding_activity', 'Onboarding Activity', '📬', 'onboarding'),
      ],
    })
    expect(screen.getByText('Onboarding Activity')).toBeInTheDocument()
  })

  it('shows a tab with a parentId when it is itself the active tab (doesn\'t vanish once selected)', () => {
    renderSidebar({
      activeTab: 'onboarding_activity',
      instanceTabs: [
        tab('onboarding', 'Onboarding', '👋'),
        tab('onboarding_activity', 'Onboarding Activity', '📬', 'onboarding'),
      ],
    })
    expect(screen.getByText('Onboarding Activity').closest('button')).toHaveClass('bg-indigo-50/90')
  })
})

describe('DashboardSidebar — external child links', () => {
  const appeals: DashboardTabDef = {
    ...tab('appeals', 'Appeals', '⚖️', 'reports'),
    href: (a) => `${a.instance_url}/admin/disputes/appeals`,
  }

  it('renders an href child as a new-tab link under its parent', () => {
    renderSidebar({ instanceTabs: [tab('reports', 'Reports', '🚩'), appeals], activeTab: 'reports' })
    const link = screen.getByText(/Appeals/).closest('a')
    expect(link).toHaveAttribute('href', 'https://mastodon.example/admin/disputes/appeals')
    expect(link).toHaveAttribute('target', '_blank')
    expect(screen.getByText('Reports').closest('button')!.parentElement).toContainElement(link)
  })

  it('hides it unless its parent is active', () => {
    renderSidebar({ instanceTabs: [tab('bot_scanner', 'Bot Scanner', '🤖'), tab('reports', 'Reports', '🚩'), appeals], activeTab: 'bot_scanner' })
    expect(screen.queryByText(/Appeals/)).not.toBeInTheDocument()
  })
})

describe('DashboardSidebar — admin flyout', () => {
  it('hides the Admin button when showAdmin is false', () => {
    renderSidebar({ showAdmin: false })
    expect(screen.queryByText('Admin')).not.toBeInTheDocument()
  })

  it('shows the Admin button and opens the flyout with app tabs', async () => {
    renderSidebar({ showAdmin: true, appTabs: [tab('app_settings', 'App Settings', '🛠️')] })
    await userEvent.click(screen.getByText('Admin'))
    expect(await screen.findByText('App Settings')).toBeInTheDocument()
  })

  it('leaves child tabs out of the flyout list', async () => {
    renderSidebar({
      showAdmin: true,
      appTabs: [tab('reports', 'Reports', '📊'), tab('reports_detail', 'Report Detail', '🔎', 'reports')],
    })
    await userEvent.click(screen.getByText('Admin'))
    expect(await screen.findByText('Reports')).toBeInTheDocument()
    expect(screen.queryByText('Report Detail')).not.toBeInTheDocument()
  })

  it('keeps the parent highlighted while one of its children is the active tab', async () => {
    renderSidebar({
      showAdmin: true, activeTab: 'reports_detail',
      appTabs: [tab('reports', 'Reports', '📊'), tab('reports_detail', 'Report Detail', '🔎', 'reports')],
    })
    await userEvent.click(screen.getByText('Admin'))
    const parent = (await screen.findByText('Reports')).closest('button')!
    expect(parent.className).toContain('bg-indigo-50')
  })

  it('selects an app tab from the flyout', async () => {
    const onSelectTab = vi.fn()
    renderSidebar({ showAdmin: true, appTabs: [tab('app_settings', 'App Settings', '🛠️')], onSelectTab })
    await userEvent.click(screen.getByText('Admin'))
    await userEvent.click(await screen.findByText('App Settings'))
    expect(onSelectTab).toHaveBeenCalledWith('app_settings')
  })

  it('opens beside the button, lifted only as far as its measured height overflows', async () => {
    const rect = (top: number) => ({ top, bottom: top + 40, left: 0, right: 200, width: 200, height: 40, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    const buttonRect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(300))
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(480)
    vi.stubGlobal('innerHeight', 900)
    try {
      renderSidebar({ showAdmin: true, appTabs: [tab('app_settings', 'App Settings', '🛠️')] })
      await userEvent.click(screen.getByText('Admin'))
      const flyout = (await screen.findByText('App Settings')).closest('div[style]') as HTMLElement
      // Fits below the button's top: aligned with it.
      expect(flyout.style.top).toBe('300px')

      await userEvent.click(screen.getByText('Admin'))
      buttonRect.mockReturnValue(rect(800))
      await userEvent.click(screen.getByText('Admin'))
      const lifted = (await screen.findByText('App Settings')).closest('div[style]') as HTMLElement
      // 900 - 480 - 8: just enough to fit, not a guessed height.
      expect(lifted.style.top).toBe('412px')
    } finally {
      buttonRect.mockRestore()
      height.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})

describe('DashboardSidebar — footer & rate limits', () => {
  it('shows a status dot for a tab that reports one', () => {
    renderSidebar({ footerTabs: [
      { ...tab('feature_on', 'Feature On', '📡'), status: () => 'on' },
      { ...tab('feature_off', 'Feature Off', '📡'), status: () => 'off' },
      tab('plain', 'Plain', '❓'),
    ] })
    expect(screen.getByText('Feature On').closest('button')!.querySelector('.bg-green-500')).not.toBeNull()
    expect(screen.getByText('Feature Off').closest('button')!.querySelector('.bg-gray-300')).not.toBeNull()
    expect(screen.getByText('Plain').closest('button')!.querySelector('.rounded-full')).toBeNull()
  })

  it('renders footer tabs and the account tab', () => {
    renderSidebar({ footerTabs: [tab('help', 'Help', '❓')] })
    expect(screen.getByText('Help')).toBeInTheDocument()
    expect(screen.getByText('Account')).toBeInTheDocument()
  })

  it('shows a rate limit meter when rateLimits is provided', () => {
    renderSidebar({ rateLimits: { limit: 300, remaining: 250, reset: new Date(Date.now() + 60_000).toISOString() } })
    expect(screen.getByText(/50\/300/)).toBeInTheDocument()
  })

  it('hides the rate limit meter when rateLimits is null', () => {
    renderSidebar({ rateLimits: null })
    expect(screen.queryByText(/\/300/)).not.toBeInTheDocument()
  })
})

describe('DashboardSidebar — mobile nav overlay', () => {
  it('shows the overlay and closes on click when navOpen is true', async () => {
    const onCloseNav = vi.fn()
    const { container } = renderSidebar({ navOpen: true, onCloseNav })
    const overlay = container.querySelector('.bg-black\\/20')
    expect(overlay).toBeInTheDocument()
    await userEvent.click(overlay!)
    expect(onCloseNav).toHaveBeenCalled()
  })

  it('hides the overlay when the host is not currently authed', () => {
    const { container } = renderSidebar({ navOpen: true, isCurrentAuthedHost: false })
    expect(container.querySelector('.bg-black\\/20')).not.toBeInTheDocument()
  })
})

describe('DashboardSidebar — tab badges', () => {
  it('shows a badge beside the matching instance tab only', () => {
    renderSidebar({
      instanceTabs: [tab('review_log', 'Review Log', '🔍'), tab('reports', 'Reports', '🚩')],
      tabBadges: { reports: { label: '10+', pulse: 0 } },
    })
    expect(screen.getByText('Reports').closest('button')).toHaveTextContent('10+')
    expect(screen.getByText('Review Log').closest('button')!.textContent).toBe('🔍Review Log')
  })

  it('animates a badge only once its list has changed', () => {
    const { rerender } = renderSidebar({
      instanceTabs: [tab('reports', 'Reports', '🚩')],
      tabBadges: { reports: { label: '3', pulse: 0 } },
    })
    expect(screen.getByText('3')).not.toHaveClass('motion-safe:animate-badge-pop')
    rerender(sidebarElement({
      instanceTabs: [tab('reports', 'Reports', '🚩')],
      tabBadges: { reports: { label: '3', pulse: 1 } },
    }))
    expect(screen.getByText('3')).toHaveClass('motion-safe:animate-badge-pop')
  })

  it('tints the badge by status instead of adding a dot', () => {
    renderSidebar({
      instanceTabs: [
        { ...tab('timeline_scan', 'On', '📡'), status: () => 'on' },
        { ...tab('reports', 'Off', '🚩'), status: () => 'off' },
      ],
      tabBadges: { timeline_scan: { label: '99+', pulse: 0 }, reports: { label: '2', pulse: 0 } },
    })
    expect(screen.getByText('99+')).toHaveClass('bg-yellow-100')
    expect(screen.getByText('2')).toHaveClass('bg-gray-200/80')
    expect(screen.getByText('On').closest('button')!.querySelector('.bg-green-500')).toBeNull()
    expect(screen.getByText('Off').closest('button')!.querySelector('.bg-gray-300')).toBeNull()
  })

  it('still shows on/off for a badged tab without a tone of its own', () => {
    renderSidebar({
      instanceTabs: [
        { ...tab('feature_on', 'On', '📡'), status: () => 'on' },
        { ...tab('feature_off', 'Off', '📡'), status: () => 'off' },
      ],
      tabBadges: { feature_on: { label: '4', pulse: 0 }, feature_off: { label: '5', pulse: 0 } },
    })
    expect(screen.getByText('4')).toHaveClass('bg-green-100')
    expect(screen.getByText('5')).toHaveClass('bg-gray-200/80')
  })

  it('keeps the label clear of the badge on one line', () => {
    renderSidebar({
      instanceTabs: [tab('timeline_scan', 'Timeline Scan', '📡'), tab('accounts', 'Accounts', '👤')],
      tabBadges: { timeline_scan: { label: '99+', pulse: 0 } },
    })
    expect(screen.getByText('Timeline Scan')).toHaveClass('whitespace-nowrap', 'truncate', 'pr-6')
    expect(screen.getByText('Accounts')).not.toHaveClass('pr-6')
  })
})
