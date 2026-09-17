// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import EmailDomainBlocksTab from './EmailDomainBlocksTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 400) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) }
}

function block(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    domain: 'spam.example',
    created_at: '2024-01-01T00:00:00Z',
    history: [],
    ...overrides,
  }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (url.startsWith('/api/admin/email_domain_blocks')) return jsonResponse({ data: [], nextMaxId: null })
    return jsonResponse({}, false)
  })
}

describe('EmailDomainBlocksTab — loading & empty states', () => {
  it('shows a loading state before blocks resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<EmailDomainBlocksTab />)
    expect(screen.getByText('Loading email domain blocks...')).toBeInTheDocument()
  })

  it('shows an error message when the request fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/admin/email_domain_blocks?limit=20': () => jsonResponse({ error: 'boom' }, false) }))
    render(<EmailDomainBlocksTab />)
    expect(await screen.findByText('boom')).toBeInTheDocument()
  })

  it('shows an empty state when there are no blocks', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<EmailDomainBlocksTab />)
    expect(await screen.findByText('No email domain blocks configured')).toBeInTheDocument()
  })
})

describe('EmailDomainBlocksTab — listing blocks', () => {
  it('renders a block with sign-up stats', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/email_domain_blocks?limit=20': () => jsonResponse({
        data: [block({ history: [{ day: '1', accounts: '2', uses: '5' }, { day: '2', accounts: '1', uses: '3' }] })],
        nextMaxId: null,
      }),
    }))
    render(<EmailDomainBlocksTab />)
    expect(await screen.findByText('spam.example')).toBeInTheDocument()
    expect(screen.getByText(/8 sign-up attempts, 3 accounts \(last 7 days\)/)).toBeInTheDocument()
  })

  it('omits the stats span when there is no history', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/email_domain_blocks?limit=20': () => jsonResponse({ data: [block()], nextMaxId: null }),
    }))
    render(<EmailDomainBlocksTab />)
    await screen.findByText('spam.example')
    expect(screen.queryByText(/sign-up attempt/)).not.toBeInTheDocument()
  })
})

describe('EmailDomainBlocksTab — add a single domain', () => {
  it('submits the form and refreshes the list', async () => {
    const fetchMock = defaultFetch({
      'POST /api/admin/email_domain_blocks': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<EmailDomainBlocksTab />)
    await screen.findByText('No email domain blocks configured')

    await userEvent.type(screen.getByPlaceholderText('spam.example.com'), 'bad.example')
    await userEvent.click(screen.getByRole('button', { name: 'Block Email Domain' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/admin/email_domain_blocks')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ domain: 'bad.example' })
    })
  })

  it('disables the submit button until a domain is entered', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<EmailDomainBlocksTab />)
    await screen.findByText('No email domain blocks configured')
    expect(screen.getByRole('button', { name: 'Block Email Domain' })).toBeDisabled()
    await userEvent.type(screen.getByPlaceholderText('spam.example.com'), 'x')
    expect(screen.getByRole('button', { name: 'Block Email Domain' })).toBeEnabled()
  })
})

describe('EmailDomainBlocksTab — bulk add', () => {
  it('toggles the bulk add form', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<EmailDomainBlocksTab />)
    await screen.findByText('No email domain blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Bulk add domains' }))
    expect(document.querySelector('textarea')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '− Hide bulk add' }))
    expect(document.querySelector('textarea')).not.toBeInTheDocument()
  })

  it('shows a live count of domains as they are typed', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<EmailDomainBlocksTab />)
    await screen.findByText('No email domain blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Bulk add domains' }))
    await userEvent.type(document.querySelector('textarea')!, 'a.example,b.example{enter}c.example')
    expect(screen.getByText('3 domains')).toBeInTheDocument()
  })

  it('submits each domain individually and reports success/failure counts', async () => {
    const fetchMock = defaultFetch({
      'POST /api/admin/email_domain_blocks': vi.fn()
        .mockResolvedValueOnce(jsonResponse({}))
        .mockResolvedValueOnce(jsonResponse({ error: 'already blocked' }, false)) as unknown as () => unknown,
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<EmailDomainBlocksTab />)
    await screen.findByText('No email domain blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Bulk add domains' }))
    await userEvent.type(document.querySelector('textarea')!, 'good.example\nbad.example')
    await userEvent.click(screen.getByRole('button', { name: 'Block All' }))

    expect(await screen.findByText('1 succeeded, 1 failed')).toBeInTheDocument()
    expect(screen.getByText(/bad.example: already blocked/)).toBeInTheDocument()
  })

  it('pauses and retries when rate limited, then finishes', async () => {
    let calls = 0
    const fetchMock = defaultFetch({
      'POST /api/admin/email_domain_blocks': () => {
        calls++
        if (calls === 1) return jsonResponse({ reset: new Date().toISOString() }, false, 429)
        return jsonResponse({})
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<EmailDomainBlocksTab />)
    await screen.findByText('No email domain blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Bulk add domains' }))
    await userEvent.type(document.querySelector('textarea')!, 'slow.example')
    await userEvent.click(screen.getByRole('button', { name: /Block All/ }))

    expect(await screen.findByText(/Rate limited — retrying at/)).toBeInTheDocument()
    expect(await screen.findByText('1 succeeded, 0 failed', {}, { timeout: 3000 })).toBeInTheDocument()
  })
})

describe('EmailDomainBlocksTab — deleting a block', () => {
  it('confirms and removes a block', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/admin/email_domain_blocks?limit=20': () => jsonResponse({ data: [block()], nextMaxId: null }),
      'DELETE /api/admin/email_domain_blocks/b1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<EmailDomainBlocksTab />)
    await screen.findByText('spam.example')

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/email_domain_blocks/b1', expect.objectContaining({ method: 'DELETE' })))
  })
})

describe('EmailDomainBlocksTab — pagination', () => {
  it('pages forward using the cursor', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/email_domain_blocks?limit=20': () => jsonResponse({ data: [block()], nextMaxId: 'cursor-2' }),
      'GET /api/admin/email_domain_blocks?limit=20&max_id=cursor-2': () => jsonResponse({ data: [block({ id: 'b2', domain: 'next.example' })], nextMaxId: null }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<EmailDomainBlocksTab />)
    await screen.findByText('spam.example')

    await userEvent.click(screen.getAllByRole('button', { name: 'Next →' })[0])
    expect(await screen.findByText('next.example')).toBeInTheDocument()
  })
})
