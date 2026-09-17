// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import IpBlocksTab from './IpBlocksTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 400) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) }
}

function ipBlock(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ip1',
    ip: '192.0.2.1',
    severity: 'no_access',
    comment: '',
    created_at: '2024-01-01T00:00:00Z',
    expires_at: null,
    ...overrides,
  }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (handlers[url]) return handlers[url]()
    if (url.startsWith('/api/admin/ip_blocks')) return jsonResponse({ data: [], nextMaxId: null })
    return jsonResponse({}, false)
  })
}

describe('IpBlocksTab — loading & empty state', () => {
  it('shows a loading state before blocks resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<IpBlocksTab />)
    expect(screen.getByText('Loading IP blocks...')).toBeInTheDocument()
  })

  it('shows an empty state when there are no blocks', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<IpBlocksTab />)
    expect(await screen.findByText('No IP blocks configured')).toBeInTheDocument()
  })

  it('shows an error message when loading fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/admin/ip_blocks?limit=20': () => jsonResponse({ error: 'boom' }, false) }))
    render(<IpBlocksTab />)
    expect(await screen.findByText('boom')).toBeInTheDocument()
  })
})

describe('IpBlocksTab — listing blocks', () => {
  it('renders a block with severity, comment, and expiry', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/ip_blocks?limit=20': () => jsonResponse({
        data: [ipBlock({ comment: 'known scraper', expires_at: '2025-01-01T00:00:00Z' })], nextMaxId: null,
      }),
    }))
    render(<IpBlocksTab />)
    expect(await screen.findByText('192.0.2.1')).toBeInTheDocument()
    expect(screen.getByText('No access')).toBeInTheDocument()
    expect(screen.getByText('known scraper')).toBeInTheDocument()
    expect(screen.getByText(/expires/)).toBeInTheDocument()
  })

  it('deletes a block after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/admin/ip_blocks?limit=20': () => jsonResponse({ data: [ipBlock()], nextMaxId: null }),
      'DELETE /api/admin/ip_blocks/ip1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<IpBlocksTab />)
    await screen.findByText('192.0.2.1')

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/ip_blocks/ip1', expect.objectContaining({ method: 'DELETE' })))
  })
})

describe('IpBlocksTab — single add form', () => {
  it('adds a new IP block via the form', async () => {
    const fetchMock = defaultFetch({ 'POST /api/admin/ip_blocks': () => jsonResponse({}) })
    vi.stubGlobal('fetch', fetchMock)
    render(<IpBlocksTab />)
    await screen.findByText('No IP blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Block IP' }))
    await userEvent.type(screen.getByPlaceholderText('192.0.2.0/24'), '203.0.113.5')
    await userEvent.click(screen.getByRole('button', { name: 'Block IP' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/admin/ip_blocks' && (init as RequestInit | undefined)?.method === 'POST')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ ip: '203.0.113.5', severity: 'sign_up_block' })
    })
  })
})

describe('IpBlocksTab — bulk add', () => {
  it('shows an entry count as IPs are typed', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<IpBlocksTab />)
    await screen.findByText('No IP blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Bulk add IPs' }))
    await userEvent.type(screen.getByPlaceholderText(/192.0.2.0\/24/), '1.1.1.1\n2.2.2.2, 3.3.3.3')
    expect(screen.getByText('3 entries')).toBeInTheDocument()
  })

  it('submits each IP as a separate request and reports results', async () => {
    const fetchMock = defaultFetch({
      'POST /api/admin/ip_blocks': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<IpBlocksTab />)
    await screen.findByText('No IP blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Bulk add IPs' }))
    await userEvent.type(screen.getByPlaceholderText(/192.0.2.0\/24/), '1.1.1.1\n2.2.2.2')
    await userEvent.click(screen.getByRole('button', { name: 'Block All' }))

    expect(await screen.findByText('2 succeeded, 0 failed')).toBeInTheDocument()
    const postCalls = fetchMock.mock.calls.filter(([url, init]) => url === '/api/admin/ip_blocks' && (init as RequestInit | undefined)?.method === 'POST')
    expect(postCalls).toHaveLength(2)
    expect(JSON.parse((postCalls[0][1] as RequestInit).body as string)).toEqual({ ip: '1.1.1.1', severity: 'sign_up_block' })
    expect(JSON.parse((postCalls[1][1] as RequestInit).body as string)).toEqual({ ip: '2.2.2.2', severity: 'sign_up_block' })
  })

  it('reports per-IP failures without failing the whole batch', async () => {
    const fetchMock = defaultFetch({
      'POST /api/admin/ip_blocks': vi.fn()
        .mockResolvedValueOnce(jsonResponse({}))
        .mockResolvedValueOnce(jsonResponse({ error: 'invalid CIDR' }, false)),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<IpBlocksTab />)
    await screen.findByText('No IP blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Bulk add IPs' }))
    await userEvent.type(screen.getByPlaceholderText(/192.0.2.0\/24/), '1.1.1.1\nnot-an-ip')
    await userEvent.click(screen.getByRole('button', { name: 'Block All' }))

    expect(await screen.findByText('1 succeeded, 1 failed')).toBeInTheDocument()
    expect(screen.getByText(/not-an-ip: invalid CIDR/)).toBeInTheDocument()
  })

  it('disables Block All until text is entered', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<IpBlocksTab />)
    await screen.findByText('No IP blocks configured')
    await userEvent.click(screen.getByRole('button', { name: '+ Bulk add IPs' }))
    expect(screen.getByRole('button', { name: 'Block All' })).toBeDisabled()
  })

  it('warns before unload while a batch is in flight, and stops once it finishes', async () => {
    let resolvePost: (v: unknown) => void = () => {}
    const postPromise = new Promise((resolve) => { resolvePost = resolve })
    const fetchMock = defaultFetch({
      'POST /api/admin/ip_blocks': () => postPromise,
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<IpBlocksTab />)
    await screen.findByText('No IP blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Bulk add IPs' }))
    await userEvent.type(screen.getByPlaceholderText(/192.0.2.0\/24/), '1.1.1.1')
    await userEvent.click(screen.getByRole('button', { name: 'Block All' }))
    await screen.findByText('Keep this tab open until it finishes')

    const duringEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(duringEvent)
    expect(duringEvent.defaultPrevented).toBe(true)

    resolvePost(jsonResponse({}))
    await screen.findByText('1 succeeded, 0 failed')

    // The listener is removed by a useEffect cleanup keyed on bulkSubmitting,
    // which runs as a passive effect after the state update that "1
    // succeeded, 0 failed" reflects — not necessarily in the same tick. Poll
    // instead of asserting once, so a slow/loaded runner doesn't race it.
    await vi.waitFor(() => {
      const afterEvent = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(afterEvent)
      expect(afterEvent.defaultPrevented).toBe(false)
    })
  })
})
