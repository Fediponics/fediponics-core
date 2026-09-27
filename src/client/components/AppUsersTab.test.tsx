// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
// Unit-testing the core implementation specifically — intentionally bypasses
// the saas_else_core alias used by app code (which would pull in the SaaS override).
// eslint-disable-next-line seam/use-alias-for-overridden
import AppUsersTab from './AppUsersTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function textResponse(text: string, ok = false) {
  return { ok, json: async () => ({}), text: async () => text }
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    token_id: '1',
    app_user_id: 10,
    last_used_at: 1700000000,
    username: 'alice',
    display_name: 'Alice',
    role: 'Admin',
    instance_url: 'https://mastodon.example',
    is_self: false,
    app_role: 'user',
    ...overrides,
  }
}

function sessionsResponse(sessions: unknown[], overrides: Record<string, unknown> = {}) {
  return jsonResponse({ sessions, has_owner: true, total_groups: sessions.length, ...overrides })
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (handlers[url]) return handlers[url]()
    if (url.startsWith('/api/app/sessions')) return sessionsResponse([])
    if (url === '/api/app/blocked') return jsonResponse([])
    return textResponse('not found', false)
  })
}

describe('AppUsersTab — loading & empty state', () => {
  it('shows a loading state before sessions resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<AppUsersTab myAppRole="owner" />)
    expect(screen.getByText('Loading...')).toBeInTheDocument()
  })

  it('shows an empty state when there are no sessions', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<AppUsersTab myAppRole="owner" />)
    expect(await screen.findByText('No active sessions')).toBeInTheDocument()
  })

  it('shows an error message when the request fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/app/sessions?page=0&limit=10': () => textResponse('boom', false) }))
    render(<AppUsersTab myAppRole="owner" />)
    expect(await screen.findByText('boom')).toBeInTheDocument()
  })
})

describe('AppUsersTab — listing sessions', () => {
  it('renders a session group with username and last active time', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([session()]) }))
    render(<AppUsersTab myAppRole="owner" />)
    expect(await screen.findByText('Alice')).toBeInTheDocument()
    expect(screen.getByText('@alice@mastodon.example')).toBeInTheDocument()
    expect(screen.getByText('Admin')).toBeInTheDocument()
  })

  it('hides session action buttons for the current user (is_self)', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([session({ is_self: true })]) }))
    render(<AppUsersTab myAppRole="owner" />)
    await screen.findByText('Alice')
    expect(screen.getByText('You')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument()
  })

  it('groups multiple sessions under the same app_user_id', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([
        session({ token_id: '1', username: 'alice', instance_url: 'https://a.example' }),
        session({ token_id: '2', username: 'alice2', instance_url: 'https://b.example', display_name: null }),
      ]),
    }))
    render(<AppUsersTab myAppRole="owner" />)
    await screen.findByText('Alice')
    expect(screen.getByText('@alice@a.example')).toBeInTheDocument()
    expect(screen.getByText('@alice2@b.example')).toBeInTheDocument()
  })
})

describe('AppUsersTab — session actions', () => {
  it('revokes a session after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([session()]),
      'DELETE /api/app/sessions/1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppUsersTab myAppRole="owner" />)
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/app/sessions/1', expect.objectContaining({ method: 'DELETE' })))
  })

  it('force re-authenticates a user after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([session()]),
      'DELETE /api/app/tokens/1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppUsersTab myAppRole="owner" />)
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Force re-auth' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/app/tokens/1', expect.objectContaining({ method: 'DELETE' })))
  })

  it('blocks a user after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([session()]),
      'POST /api/app/blocked': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppUsersTab myAppRole="owner" />)
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Block' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/app/blocked' && (init as RequestInit | undefined)?.method === 'POST')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ username: 'alice', display_name: 'Alice' })
    })
  })

  it('does not act when the confirmation is declined', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const fetchMock = defaultFetch({ 'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([session()]) })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppUsersTab myAppRole="owner" />)
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/app/sessions/1')).toBe(false)
  })
})

describe('AppUsersTab — role management', () => {
  it('shows role controls only for the owner viewer, not for self', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([session({ app_role: 'user' })]) }))
    render(<AppUsersTab myAppRole="owner" />)
    await screen.findByText('Alice')
    expect(screen.getByRole('button', { name: 'Make owner' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make admin' })).toBeInTheDocument()
  })

  it('hides role controls for a non-owner viewer', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([session({ app_role: 'user' })]) }))
    render(<AppUsersTab myAppRole="admin" />)
    await screen.findByText('Alice')
    expect(screen.queryByRole('button', { name: 'Make owner' })).not.toBeInTheDocument()
  })

  it('changes a role via the API', async () => {
    const fetchMock = defaultFetch({
      'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([session({ app_role: 'user' })]),
      'PUT /api/app/roles': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppUsersTab myAppRole="owner" />)
    await screen.findByText('Alice')

    await userEvent.click(screen.getByRole('button', { name: 'Make admin' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/app/roles')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ app_user_id: 10, role: 'admin' })
    })
  })
})

describe('AppUsersTab — no owner banner', () => {
  it('offers to claim ownership when there is no owner and the server allows it', async () => {
    const fetchMock = defaultFetch({
      'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([], { has_owner: false, can_claim_owner: true }),
      'POST /api/app/claim-owner': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppUsersTab myAppRole="user" />)
    expect(await screen.findByText(/No owner has been assigned/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Claim ownership' })).toBeInTheDocument()
  })

  it('hides the claim button when this user is not the first user of the app', async () => {
    const fetchMock = defaultFetch({
      'GET /api/app/sessions?page=0&limit=10': () => sessionsResponse([], { has_owner: false, can_claim_owner: false }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppUsersTab myAppRole="admin" />)
    expect(await screen.findByText(/Only the first user of this app can claim ownership/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Claim ownership' })).not.toBeInTheDocument()
  })
})

describe('AppUsersTab — blocked users', () => {
  it('lists blocked users and unblocks after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      '/api/app/blocked': () => jsonResponse([{ id: 'block-abc123', username: 'spammer', instance_url: 'https://bad.example', display_name: null, created_at: 1700000000 }]),
      'DELETE /api/app/blocked/block-abc123': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppUsersTab myAppRole="owner" />)
    expect(await screen.findByText('spammer')).toBeInTheDocument()
    expect(screen.getByText('Blocked', { selector: 'h3' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Unblock' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/app/blocked/block-abc123', expect.objectContaining({ method: 'DELETE' })))
  })
})

describe('AppUsersTab — filtering', () => {
  it('debounces the filter input before refetching', async () => {
    const fetchMock = defaultFetch()
    vi.stubGlobal('fetch', fetchMock)
    render(<AppUsersTab myAppRole="owner" />)
    await screen.findByText('No active sessions')
    const callsBefore = fetchMock.mock.calls.length

    await userEvent.type(screen.getByPlaceholderText('Filter by username or instance…'), 'bob')
    expect(fetchMock.mock.calls.length).toBe(callsBefore)

    await waitFor(() => {
      const newCalls = fetchMock.mock.calls.slice(callsBefore)
      expect(newCalls.some(([url]) => typeof url === 'string' && url.includes('q=bob'))).toBe(true)
    }, { timeout: 1000 })
  })
})
