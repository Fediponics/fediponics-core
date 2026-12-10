// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import Dashboard from 'saas_else_core/pages/Dashboard'
import type { AuthStatus } from '../auth-types.ts'
import type { DashboardTabDef } from '../lib/appTabs.tsx'

vi.mock('../components/DashboardHeader.tsx', () => ({
  default: ({ onNavigateHome }: { onNavigateHome: () => void }) => <button onClick={onNavigateHome}>logo</button>,
}))
vi.mock('../components/DashboardSidebar.tsx', () => ({
  default: ({ instanceTabs }: { instanceTabs: DashboardTabDef[] }) =>
    <nav data-testid="sidebar">{instanceTabs.map(t => t.id).join(',')}</nav>,
}))
vi.mock('../components/DashboardContent.tsx', () => ({
  default: ({ activeTab }: { activeTab: string }) => <main>content:{activeTab}</main>,
}))
vi.mock('saas_else_core/components/BackgroundDecoration', () => ({ default: () => null }))
vi.mock('saas_else_core/lib/useHelloEmoji', () => ({ useHelloEmoji: () => ({}) }))
vi.mock('saas_else_core/lib/appTabs', () => ({
  appTabs: [],
  footerTabs: [
    { id: 'pricing', label: 'Pricing', icon: '💰', homeWhenInactive: true },
    { id: 'secret', label: 'Secret', icon: '🔒', visible: (auth: AuthStatus) => auth.username === 'bob' },
  ],
  renderAppTab: () => null,
}))

class MockEventSource {
  static instances: MockEventSource[] = []
  onmessage: ((e: MessageEvent<string>) => void) | null = null
  constructor(public url: string) { MockEventSource.instances.push(this) }
  close() {}
}

const fetchMock = vi.fn(() => Promise.resolve(new Response('null')))

beforeEach(() => {
  MockEventSource.instances = []
  fetchMock.mockClear()
  vi.stubGlobal('EventSource', MockEventSource)
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => vi.unstubAllGlobals())

function renderAt(path: string, overrides: Partial<AuthStatus> = {}) {
  const auth: AuthStatus = {
    authenticated: true, instance_url: 'https://mastodon.example', username: 'alice', scope: 'read', app_role: 'user',
    ...overrides,
  }
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/*" element={<Dashboard auth={auth} onLogout={vi.fn()} onRefresh={vi.fn()} />} />
      </Routes>
    </MemoryRouter>
  )
}

const fetchedUrls = () => fetchMock.mock.calls.map(c => String((c as unknown[])[0]))

describe('Dashboard tab visibility', () => {
  it('treats a tab whose visible() is false as if it did not exist', () => {
    renderAt('/secret')
    expect(screen.getByText('content:overview')).toBeTruthy()
  })

  it('routes to the tab when visible() is true', () => {
    renderAt('/secret', { username: 'bob' })
    expect(screen.getByText('content:secret')).toBeTruthy()
  })
})

describe('Dashboard header logo', () => {
  it('goes to the overview tab', () => {
    renderAt('/mastodon.example/bot_scanner')
    expect(screen.getByText('content:bot_scanner')).toBeTruthy()
    act(() => screen.getByText('logo').click())
    expect(screen.getByText('content:overview')).toBeTruthy()
  })
})

describe('Dashboard old /settings links', () => {
  it("land on the instance's Settings tab", () => {
    renderAt('/settings')
    expect(screen.getByText('content:settings')).toBeTruthy()
  })
})

describe('Dashboard Blocks tab', () => {
  it('replaces the three block-list tabs in the sidebar', () => {
    renderAt('/mastodon.example/blocks/ip')
    expect(screen.getByText('content:blocks')).toBeTruthy()
    const tabs = screen.getByTestId('sidebar').textContent!.split(',')
    expect(tabs).toContain('blocks')
    expect(tabs).not.toContain('federation')
  })

  it.each([['federation', 'content:blocks'], ['email_domain_blocks', 'content:blocks'], ['ip_blocks', 'content:blocks']])(
    'sends the old %s link to Blocks', (old, expected) => {
      renderAt(`/mastodon.example/${old}`)
      expect(screen.getByText(expected)).toBeTruthy()
    })

  it('keeps the query and hash of an old link', () => {
    const auth: AuthStatus = { authenticated: true, instance_url: 'https://mastodon.example', username: 'alice', scope: 'read', app_role: 'user' }
    const Where = () => { const l = useLocation(); return <p>at:{l.pathname}{l.search}{l.hash}</p> }
    render(
      <MemoryRouter initialEntries={['/mastodon.example/ip_blocks?q=1#add']}>
        <Routes><Route path="/*" element={<><Dashboard auth={auth} onLogout={vi.fn()} onRefresh={vi.fn()} /><Where /></>} /></Routes>
      </MemoryRouter>
    )
    expect(screen.getByText('at:/mastodon.example/blocks/ip?q=1#add')).toBeTruthy()
  })
})

describe('Dashboard external-link tabs', () => {
  it('gives them no route of their own', () => {
    renderAt('/mastodon.example/appeals')
    expect(screen.getByText('content:overview')).toBeTruthy()
  })
})

describe('Dashboard with an inactive subscription', () => {
  it('sends the default tab to the inactive home tab', () => {
    renderAt('/', { subscription_active: false })
    expect(screen.getByText('content:pricing')).toBeTruthy()
  })

  it('sends a deep link to an instance tab to the inactive home tab', () => {
    renderAt('/mastodon.example/bot_scanner', { subscription_active: false })
    expect(screen.getByText('content:pricing')).toBeTruthy()
  })

  it("leaves the instance's Settings reachable, and in the sidebar", () => {
    renderAt('/mastodon.example/settings', { subscription_active: false })
    expect(screen.getByText('content:settings')).toBeTruthy()
    expect(screen.getByTestId('sidebar').textContent).toBe('settings')
  })

  it('leaves Account reachable', () => {
    renderAt('/account', { subscription_active: false })
    expect(screen.getByText('content:account')).toBeTruthy()
  })

  it('hides instance tabs and skips the instance API calls', () => {
    renderAt('/pricing', { subscription_active: false })
    expect(screen.getByTestId('sidebar').textContent).toBe('settings')
    expect(MockEventSource.instances).toHaveLength(0)
    expect(fetchedUrls()).toEqual([])
  })
})

describe('Dashboard with an active or absent subscription flag', () => {
  it.each([true, undefined])('shows instance tabs when subscription_active is %s', (subscription_active) => {
    renderAt('/', { subscription_active })
    expect(screen.getByText('content:overview')).toBeTruthy()
    expect(screen.getByTestId('sidebar').textContent).toContain('bot_scanner')
    expect(MockEventSource.instances).toHaveLength(1)
    expect(fetchedUrls()).toContain('/api/rate-limits')
  })
})

describe('Dashboard on an instance switch', () => {
  const auth = (instance_url: string): AuthStatus =>
    ({ authenticated: true, instance_url, username: 'alice', scope: 'read', app_role: 'user' })
  const tree = (a: AuthStatus) => (
    <MemoryRouter initialEntries={['/']}>
      <Routes><Route path="/*" element={<Dashboard auth={a} onLogout={vi.fn()} onRefresh={vi.fn()} />} /></Routes>
    </MemoryRouter>
  )

  it('reopens the scanner stream, which the server binds to the instance it opened under', () => {
    const { rerender } = render(tree(auth('https://a.social')))
    const first = MockEventSource.instances[0]
    const close = vi.spyOn(first, 'close')

    rerender(tree(auth('https://b.social')))

    expect(close).toHaveBeenCalled()
    expect(MockEventSource.instances).toHaveLength(2)
  })

  it('reloads the rate limits for the new instance', () => {
    const { rerender } = render(tree(auth('https://a.social')))
    const rateLimitCalls = () => fetchedUrls().filter(u => u === '/api/rate-limits').length
    expect(rateLimitCalls()).toBe(1)

    rerender(tree(auth('https://b.social')))

    expect(rateLimitCalls()).toBe(2)
  })
})

describe('Dashboard tab badges', () => {
  const countCalls = () => fetchedUrls().filter(u => u.startsWith('/api/scanner/scan-results/pending-count')).length
  const emit = (data: object) => act(() => {
    MockEventSource.instances[0].onmessage?.({ data: JSON.stringify(data) } as MessageEvent<string>)
  })

  it('recounts when a scan finishes, not on the first state message', async () => {
    renderAt('/')
    expect(countCalls()).toBe(1)
    emit({ _type: 'scanner_state', enabled: true, is_scanning: false })
    expect(countCalls()).toBe(1)
    emit({ _type: 'scanner_state', enabled: true, is_scanning: true })
    emit({ _type: 'scanner_state', enabled: true, is_scanning: false })
    expect(countCalls()).toBe(2)
  })

  it('skips the reports count when the plan lacks reports', () => {
    renderAt('/', { entitlements: { reports: false } as AuthStatus['entitlements'] })
    expect(countCalls()).toBe(1)
    expect(fetchedUrls().some(u => u.startsWith('/api/admin/reports'))).toBe(false)
  })

  it('fetches the reports count when reports are entitled', () => {
    renderAt('/')
    expect(fetchedUrls()).toContain('/api/admin/reports?limit=11')
  })
})
