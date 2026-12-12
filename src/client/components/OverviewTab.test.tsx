// @vitest-environment jsdom
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import OverviewTab from './OverviewTab.tsx'
import type { OverviewReports, OverviewReportsResponse, OverviewSummary } from '../../shared/overview.ts'

const apiFetchMock = vi.hoisted(() => vi.fn())
vi.mock('../lib/api.ts', () => ({ apiFetch: apiFetchMock }))

function summary(overrides: Partial<OverviewSummary> = {}): OverviewSummary {
  return {
    attention: [],
    scanner: {
      enabled: true, is_scanning: false, last_run_at: null, interval_minutes: 5,
      week: { checked: 0, actioned: 0, silenced: 0, frozen: 0, suspended: 0 },
      monitored: 0, recent_signups: [], recent_signup_count: 0, recent_actions: [], welcome_counts: null,
    },
    timeline_scan: {
      enabled: true, health: 'connected', blocker: null, review_count: 0,
      week: { posts_seen: 1200, posts_matched: 5, reported: 3, dismissed: 1 },
    },
    onboarding: { enabled: true, quiet_now: false, enabled_posts: 2, waiting: 3, sent_week: 9 },
    ...overrides,
  }
}

function reportsSummary(overrides: Partial<OverviewReports> = {}): OverviewReports {
  return {
    open: 0, more: false, oldest_open_at: null, by_category: {}, remote: 0, unassigned: 0,
    about_new_accounts: 0, about_new_flagged: 0, by_timeline_scan: 0, attention: [], ...overrides,
  }
}

// Answers each endpoint; reports default to none open.
function respond(body: OverviewSummary, reports: OverviewReportsResponse | number = reportsSummary()) {
  apiFetchMock.mockImplementation(async (url: string) => url === '/api/overview/reports'
    ? (typeof reports === 'number' ? new Response('{}', { status: reports }) : new Response(JSON.stringify(reports)))
    : new Response(JSON.stringify(body)))
}

// The page remembers the last summary per instance, so each test uses its own.
let n = 0
function renderTab() {
  const instanceUrl = `https://overview-${++n}.example`
  const utils = render(<MemoryRouter><OverviewTab instanceUrl={instanceUrl} /></MemoryRouter>)
  return { ...utils, instanceUrl, host: new URL(instanceUrl).hostname }
}

beforeEach(() => apiFetchMock.mockReset())

describe('OverviewTab', () => {
  it('loads the summary in one request and reports in another, with placeholders meanwhile', async () => {
    respond(summary())
    renderTab()
    expect(screen.getByLabelText('Loading overview')).toBeInTheDocument()
    expect(await screen.findByText('All quiet.')).toBeInTheDocument()
    expect(apiFetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/overview', '/api/overview/reports'])
  })

  it('lists what needs attention, each linking to the tab that fixes it', async () => {
    respond(summary({
      attention: [
        { id: 'timeline-no-account', severity: 'error', tab: 'timeline_scan', message: 'Timeline scan is on but has no account to run as' },
        { id: 'scanner-pending-review', severity: 'info', tab: 'review_log', message: '2 sign-ups are waiting for approval in the Review Log' },
      ],
    }))
    const { host } = renderTab()
    const list = await screen.findByRole('list', { name: 'Needs attention' })
    const links = within(list).getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual([`/${host}/timeline_scan`, `/${host}/review_log`])
    expect(links[0]).toHaveTextContent('Problem: Timeline scan is on but has no account to run as')
    expect(screen.queryByText('All quiet.')).toBeNull()
  })

  it('shows a status card per feature', async () => {
    respond(summary())
    renderTab()
    expect(await screen.findByText('Running')).toBeInTheDocument()
    expect(screen.getByText(/1,200 posts checked this week · 3 reported/)).toBeInTheDocument()
    expect(screen.getByText(/9 welcome posts sent this week · 3 waiting/)).toBeInTheDocument()
  })

  it('says when timeline scan is blocked and onboarding is in quiet hours', async () => {
    respond(summary({
      timeline_scan: { ...summary().timeline_scan!, health: 'not_running', blocker: 'not_signed_in' },
      onboarding: { ...summary().onboarding!, quiet_now: true },
    }))
    renderTab()
    expect(await screen.findByText('Not running')).toBeInTheDocument()
    expect(screen.getByText('Paused for quiet hours')).toBeInTheDocument()
  })

  it("points to the tab of a feature the plan doesn't include", async () => {
    respond(summary({ timeline_scan: null, onboarding: null }))
    const { host } = renderTab()
    const notOnPlan = await screen.findAllByText(/Not included in your plan/)
    expect(notOnPlan).toHaveLength(2)
    expect(notOnPlan[0].closest('a')).toHaveAttribute('href', `/${host}/timeline_scan`)
  })

  it('shows the last summary at once on a return visit, while it refreshes', async () => {
    respond(summary())
    const first = renderTab()
    await screen.findByText('All quiet.')
    first.unmount()

    let finish!: (r: Response) => void
    const slowSummary = new Promise<Response>((resolve) => { finish = resolve })
    apiFetchMock.mockImplementation(async (url: string) =>
      url === '/api/overview' ? slowSummary : new Response(JSON.stringify(reportsSummary())))
    render(<MemoryRouter><OverviewTab instanceUrl={first.instanceUrl} /></MemoryRouter>)
    expect(screen.getByText('All quiet.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Loading overview')).toBeNull()

    // The refreshed summary then replaces it.
    finish(new Response(JSON.stringify(summary({ timeline_scan: null }))))
    expect(await screen.findAllByText(/Not included in your plan/)).toHaveLength(1)
  })

  it('says so when the overview cannot load', async () => {
    apiFetchMock.mockResolvedValue(new Response('{}', { status: 500 }))
    renderTab()
    expect(await screen.findByText(/couldn't be loaded/)).toBeInTheDocument()
  })
})

describe('OverviewTab — this week and welcomes', () => {
  const weekRows = async () => within(await screen.findByRole('list', { name: 'This week' })).getAllByRole('listitem')

  it('gives each feature in use one line in this week', async () => {
    const base = summary()
    respond(summary({ scanner: { ...base.scanner, week: { checked: 1234, actioned: 12, silenced: 5, frozen: 4, suspended: 3 } } }))
    renderTab()
    const rows = await weekRows()
    expect(rows.map((r) => r.textContent)).toEqual([
      'Bot Scanner1,234 checked12 actioned5 silenced4 frozen3 suspendedOpen →',
      'Timeline Scan1,200 posts checked5 matched a rule3 reported1 dismissedOpen →',
      'Onboarding9 welcome posts sent3 sign-ups waiting nowOpen →',
    ])
  })

  it("says the scanner is watching before it has numbers for the week", async () => {
    respond(summary())
    renderTab()
    expect((await weekRows())[0]).toHaveTextContent('Armed and watching. Numbers appear here after the first scan.')
  })

  it('leaves out the lines of features that are off and quiet', async () => {
    respond(summary({
      timeline_scan: { ...summary().timeline_scan!, enabled: false, week: { posts_seen: 0, posts_matched: 0, reported: 0, dismissed: 0 } },
      onboarding: { enabled: false, quiet_now: false, enabled_posts: 0, waiting: 0, sent_week: 0 },
    }))
    renderTab()
    const rows = await weekRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('Bot Scanner')
  })

  it('shows whether each recent sign-up was welcomed', async () => {
    const base = summary().scanner
    const signup = (id: string, welcome: 'welcomed' | 'waiting' | null, note: string | null = null) =>
      ({ account_id: id, username: id, score: 5, scanned_at: Math.floor(Date.now() / 1000), welcome, welcome_note: note })
    respond(summary({
      scanner: {
        ...base, recent_signup_count: 3, welcome_counts: { welcomed: 1, waiting: 1 },
        recent_signups: [signup('ann', 'welcomed'), signup('bo', 'waiting', 'quiet hours'), signup('cy', null)],
      },
    }))
    renderTab()
    expect(await screen.findByText('1 welcomed · 1 waiting for a welcome')).toBeInTheDocument()
    expect(screen.getByText('Welcomed')).toBeInTheDocument()
    expect(screen.getByText('Welcome queued')).toHaveAttribute('title', 'Held back: quiet hours')
  })
})

describe('OverviewTab — reports', () => {
  it('shows open reports in their card and adds their items to the attention list', async () => {
    respond(summary(), reportsSummary({
      open: 7, oldest_open_at: new Date(Date.now() - 4 * 86_400_000).toISOString(), by_category: { spam: 5, violation: 2 }, remote: 3,
      by_timeline_scan: 2,
      attention: [{ id: 'reports-open', severity: 'warning', tab: 'reports', message: '7 open reports, the oldest waiting 4 days' }],
    }))
    const { host } = renderTab()
    expect(await screen.findByText('7 open')).toBeInTheDocument()
    expect(screen.getByText(/5 spam, 2 rule violation · 3 from other servers · 2 filed by Timeline Scan/)).toBeInTheDocument()
    const item = within(screen.getByRole('list', { name: 'Needs attention' })).getByRole('link')
    expect(item).toHaveTextContent('7 open reports, the oldest waiting 4 days')
    expect(item).toHaveAttribute('href', `/${host}/reports`)
  })

  it("doesn't say all quiet until reports have loaded", async () => {
    let finish!: (r: Response) => void
    const slowReports = new Promise<Response>((resolve) => { finish = resolve })
    apiFetchMock.mockImplementation(async (url: string) =>
      url === '/api/overview/reports' ? slowReports : new Response(JSON.stringify(summary())))
    renderTab()
    expect(await screen.findAllByText('Bot Scanner')).not.toHaveLength(0)
    expect(screen.queryByText('All quiet.')).toBeNull()
    finish(new Response(JSON.stringify(reportsSummary())))
    expect(await screen.findByText('All quiet.')).toBeInTheDocument()
  })

  it("leaves the card out when the viewer's Mastodon role can't see reports", async () => {
    respond(summary(), { unavailable: true })
    renderTab()
    expect(await screen.findByText('All quiet.')).toBeInTheDocument()
    expect(screen.queryByText('Reports')).toBeNull()
  })

  it("says it couldn't load when something else refuses, such as a Fediponics gate", async () => {
    respond(summary(), 403)
    renderTab()
    expect(await screen.findByText("Couldn't load")).toBeInTheDocument()
  })

  const sevenOpen = reportsSummary({ open: 7, oldest_open_at: new Date().toISOString(), by_category: { spam: 7 } })
  const renderAs = (instanceUrl: string, viewer: string) =>
    render(<MemoryRouter><OverviewTab instanceUrl={instanceUrl} viewer={viewer} /></MemoryRouter>)

  it("never shows one viewer's remembered reports to the next to sign in", async () => {
    const instanceUrl = `https://overview-${++n}.example`
    respond(summary(), sevenOpen)
    const admin = renderAs(instanceUrl, 'admin')
    expect(await screen.findByText('7 open')).toBeInTheDocument()
    admin.unmount()

    apiFetchMock.mockImplementation(async (url: string) =>
      url === '/api/overview/reports' ? new Promise(() => {}) : new Response(JSON.stringify(summary())))
    renderAs(instanceUrl, 'moderator')
    expect(await screen.findAllByText('Bot Scanner')).not.toHaveLength(0)
    expect(screen.queryByText('7 open')).toBeNull()
  })

  it('drops remembered reports when the refresh fails', async () => {
    const instanceUrl = `https://overview-${++n}.example`
    respond(summary(), sevenOpen)
    const first = renderAs(instanceUrl, 'admin')
    expect(await screen.findByText('7 open')).toBeInTheDocument()
    first.unmount()

    respond(summary(), 502)
    renderAs(instanceUrl, 'admin')
    expect(await screen.findByText("Couldn't load")).toBeInTheDocument()
    expect(screen.queryByText('7 open')).toBeNull()
  })

  it("says so when Mastodon doesn't answer, without blocking the rest", async () => {
    respond(summary(), 502)
    renderTab()
    expect(await screen.findByText("Couldn't load")).toBeInTheDocument()
    expect(screen.getAllByText('Bot Scanner')).not.toHaveLength(0)
  })

  it("doesn't ask for reports when the plan leaves them out", async () => {
    respond(summary())
    const instanceUrl = `https://overview-${++n}.example`
    render(<MemoryRouter><OverviewTab instanceUrl={instanceUrl} reportsLocked /></MemoryRouter>)
    expect(await screen.findByText('All quiet.')).toBeInTheDocument()
    expect(apiFetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/overview'])
    expect(screen.getAllByText(/Not included in your plan/)).toHaveLength(1)
  })
})

describe('OverviewTab — dev preview', () => {
  it('shows example data from ?preview= without calling the API', async () => {
    render(<MemoryRouter initialEntries={['/overview?preview=busy']}><OverviewTab instanceUrl="https://preview.example" /></MemoryRouter>)
    expect(await screen.findByText('23 open')).toBeInTheDocument()
    expect(screen.getByText(/1,284/)).toBeInTheDocument()
    expect(apiFetchMock).not.toHaveBeenCalled()
  })

  it('shows the plan-locked cards for ?preview=basic', async () => {
    render(<MemoryRouter initialEntries={['/overview?preview=basic']}><OverviewTab instanceUrl="https://preview.example" /></MemoryRouter>)
    expect(await screen.findAllByText(/Not included in your plan/)).toHaveLength(3)
  })
})
