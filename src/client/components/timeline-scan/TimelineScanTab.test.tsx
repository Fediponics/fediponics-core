// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import TimelineScanTab from './TimelineScanTab.tsx'

const ACCOUNT = {
  token_id: 't1', username: 'modbot', chosen_state: 'ok', can_report: true, signed_in: true, is_you: true,
  all_tokens_ephemeral: false, also_kept_by: [], available: [],
}
const NO_ACCOUNT = { ...ACCOUNT, token_id: null, username: null, chosen_state: 'none' }

const CONFIG = {
  enabled: true, ephemeral_token_mode: false, storage_notice: false, stream_status: 'connected', stream_error: null,
  stream_updated_at: null, posts_seen: 0, posts_seen_since: null, scope: 'all', report_limit: 30, report_limit_until: null, report_limit_by: null,
}

const RULE = {
  id: 'r1', name: 'Spam links', enabled: true, mode: 'review', forward: false, report_comment: '', updated_at: 1,
  groups: [[{ field: 'link_domain', operator: 'contains', value: 'share.google' }]], posts_checked: 0, posts_matched: 0,
}

const POST = {
  id: 5, status_id: '99', status_url: 'https://bad.example/@s/99', account_acct: 's@bad.example', text_snapshot: 'buy now',
  state: 'pending', report_rule_id: null, error: null, decided_by_label: null, decided_at: null, status_deleted_at: null,
  edited_at: null, created_at: 1700000000, rules: [{ rule_id: 'r1', rule_name: 'Spam links', matched_group: 0 }],
}

type Route = (body: unknown) => unknown
let state: Record<string, unknown>
let routes: Record<string, Route>
let calls: { method: string; url: string; body: unknown }[]

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

function stubApi(overrides: Record<string, unknown> = {}) {
  state = { config: CONFIG, account: ACCOUNT, can_raise_report_limit: false, rules: [RULE], review_count: 1, at_match_limit: false, ...overrides }
  routes = {}
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method, url, body })
    const route = routes[`${method} ${url.split('?')[0]}`]
    if (route) {
      const out = route(body)
      return out instanceof Response ? out : json(out)
    }
    if (url === '/api/timeline-scan') return state.error ? json({ error: state.error }, 500) : json(state)
    if (url.startsWith('/api/timeline-scan/posts?')) return json(state.posts ?? [POST])
    return json({ error: 'unexpected' }, 404)
  }))
}

const settings = (config: object = {}) => ({ config: { ...CONFIG, ...config }, account: ACCOUNT, can_raise_report_limit: false })
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url)

beforeEach(() => stubApi())
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('TimelineScanTab', () => {
  it('shows why it failed to load', async () => {
    stubApi({ error: 'Not found' })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    expect(await screen.findByText('Not found')).toBeInTheDocument()
  })

  it('keeps the page through a failed poll, such as a 502 during a deploy', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(<TimelineScanTab />, { wrapper: MemoryRouter })
      expect(await screen.findByText('buy now')).toBeInTheDocument()
      routes['GET /api/timeline-scan'] = () => new Response('<html>502 Bad Gateway</html>', { status: 502 })
      await vi.advanceTimersByTimeAsync(5000)
      await waitFor(() => expect(sent('GET', '/api/timeline-scan')).toHaveLength(2))
      expect(screen.queryByText(/The server returned an error/)).not.toBeInTheDocument()
      expect(screen.getByText('buy now')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('can be switched on for a signed-out choice, and off whatever its account, but not on with none', async () => {
    stubApi({ config: { ...CONFIG, enabled: false }, account: { ...ACCOUNT, token_id: null, chosen_state: 'signed_out' } })
    const { unmount } = render(<TimelineScanTab />, { wrapper: MemoryRouter })
    expect(await screen.findByRole('switch', { name: 'Timeline scan on' })).toBeEnabled()
    expect(screen.getByText('@modbot is signed out. It runs once they sign in to Fediponics again.')).toBeInTheDocument()
    unmount()

    stubApi({ account: { ...ACCOUNT, token_id: null, chosen_state: 'unusable' } })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    expect(await screen.findByRole('switch', { name: 'Timeline scan on' })).toBeEnabled()
    expect(screen.getByText("@modbot's token can't be used. They need to sign in to Fediponics again, or you choose another account.")).toBeInTheDocument()
  })

  it('opens on Setup until it has an account and a rule, and on Review after', async () => {
    stubApi({ config: { ...CONFIG, enabled: false }, account: NO_ACCOUNT, rules: [] })
    const { unmount } = render(<TimelineScanTab />, { wrapper: MemoryRouter })
    expect(await screen.findByRole('tab', { name: 'Setup' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('switch', { name: 'Timeline scan on' })).toBeDisabled()
    expect(screen.getByText('Choose the account it runs as to turn it on.')).toBeInTheDocument()
    unmount()

    stubApi()
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    expect(await screen.findByRole('tab', { name: /Review/ })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('buy now')).toBeInTheDocument()
  })

  it('explains that its own Ephemeral toggle was replaced, until dismissed', async () => {
    stubApi({ config: { ...CONFIG, storage_notice: true } })
    routes['DELETE /api/timeline-scan/storage-notice'] = () => settings({ storage_notice: false })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    const notice = await screen.findByTestId('storage-notice')
    expect(notice).toHaveTextContent('now keeps its account')
    await userEvent.click(within(notice).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByTestId('storage-notice')).toBeNull())
  })

  it("hides that notice once the instance is Ephemeral, since it says tokens are stored", async () => {
    stubApi({ config: { ...CONFIG, storage_notice: true, ephemeral_token_mode: true } })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    expect(await screen.findByText('buy now')).toBeInTheDocument()
    expect(screen.queryByTestId('storage-notice')).toBeNull()
  })

  it('switches timeline scan off with the master switch', async () => {
    routes['PUT /api/timeline-scan/enabled'] = () => settings({ enabled: false })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('switch', { name: 'Timeline scan on' }))
    await waitFor(() => expect(screen.getByText('Timeline scan off')).toBeInTheDocument())
    expect(sent('PUT', '/api/timeline-scan/enabled')[0].body).toEqual({ enabled: false })
  })

  it('shows the stream error only while it is on', async () => {
    stubApi({ config: { ...CONFIG, stream_error: 'Mastodon rejected @modbot\'s token.' } })
    const { unmount } = render(<TimelineScanTab />, { wrapper: MemoryRouter })
    expect(await screen.findByText(/rejected @modbot's token/)).toBeInTheDocument()
    unmount()
    stubApi({ config: { ...CONFIG, enabled: false, stream_error: 'Mastodon rejected @modbot\'s token.' } })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    await screen.findByText('Timeline scan off')
    expect(screen.queryByText(/rejected @modbot's token/)).not.toBeInTheDocument()
  })

  it('takes a dismissed post out of the review queue', async () => {
    routes['POST /api/timeline-scan/posts/5/dismiss'] = () => ({ ...POST, state: 'dismissed', text_snapshot: null })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText('buy now')).not.toBeInTheDocument())
    expect(sent('POST', '/api/timeline-scan/posts/5/dismiss')).toHaveLength(1)
  })

  it('explains an empty queue by what is missing', async () => {
    stubApi({ config: { ...CONFIG, enabled: false }, posts: [], review_count: 0 })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    expect(await screen.findByText('Timeline scan is off. Turn it on above to watch the stream.')).toBeInTheDocument()
    expect(screen.getByText('All caught up')).toBeInTheDocument()
  })

  it('warns at the match limit, linking to Setup', async () => {
    stubApi({ at_match_limit: true })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    const alert = await screen.findByRole('alert')
    await userEvent.click(within(alert).getByRole('button', { name: 'Setup' }))
    expect(screen.getByRole('tab', { name: 'Setup' })).toHaveAttribute('aria-selected', 'true')
  })

  it('asks before a scope change sends reporting rules back to review, and says so after', async () => {
    stubApi({ rules: [{ ...RULE, mode: 'report', posts_checked: 300 }] })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    routes['PUT /api/timeline-scan/scope'] = () => ({ ...settings({ scope: 'local' }), stopped_reporting: 1 })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('tab', { name: 'Setup' }))
    await userEvent.selectOptions(screen.getByLabelText('Scan posts from'), 'local')
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/the rule that reports goes back to review only/))
    expect(sent('PUT', '/api/timeline-scan/scope')).toHaveLength(0)

    await userEvent.selectOptions(screen.getByLabelText('Scan posts from'), 'local')
    expect(await screen.findByText(/A rule is back to review only, as the posts scanned changed/)).toBeInTheDocument()
    expect(sent('PUT', '/api/timeline-scan/scope')[0].body).toEqual({ scope: 'local' })
  })

  it('deletes a rule only once confirmed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    routes['DELETE /api/timeline-scan/rules/r1'] = () => ({ ok: true })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('tab', { name: 'Setup' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Delete the rule “Spam links”/))
    expect(sent('DELETE', '/api/timeline-scan/rules/r1')).toHaveLength(0)
    confirm.mockReturnValue(true)
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(sent('DELETE', '/api/timeline-scan/rules/r1')).toHaveLength(1))
  })

  it('runs a test and shows its matches and note, until cleared', async () => {
    routes['POST /api/timeline-scan/test'] = () => ({
      mode: 'search', checked: 0, matched: 0, note: 'Search found no posts.', posts: [],
    })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    await userEvent.click(await screen.findByRole('tab', { name: 'Setup' }))
    await userEvent.click(screen.getByRole('button', { name: 'Search Mastodon for the rules\' text' }))
    expect(await screen.findByText('Checked 0 posts, 0 matched.')).toBeInTheDocument()
    expect(screen.getByText('Search found no posts.')).toBeInTheDocument()
    expect(sent('POST', '/api/timeline-scan/test')[0].body).toEqual({ mode: 'search' })
    await userEvent.click(screen.getByRole('button', { name: 'Clear results' }))
    expect(screen.queryByText('Checked 0 posts, 0 matched.')).not.toBeInTheDocument()
  })

  it('can\'t test without an account or a rule, and says which', async () => {
    stubApi({ rules: [] })
    render(<TimelineScanTab />, { wrapper: MemoryRouter })
    expect(await screen.findByText('Add a rule above to test it.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check the latest 200 public posts' })).toBeDisabled()
  })
})
