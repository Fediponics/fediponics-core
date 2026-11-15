// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import WarningPresetsTab from './WarningPresetsTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body, text: async () => JSON.stringify(body) }
}

const presets = [{ id: 1, title: 'Spam', text: 'Your account posted spam.', created_at: 0, updated_at: 0 }]

function stubFetch(handlers: Record<string, (init?: RequestInit) => unknown> = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key](init)
    if (key === 'GET /api/warning-presets') return jsonResponse({ presets })
    return jsonResponse({ error: 'unhandled' }, false)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const bodyOf = (fetchMock: ReturnType<typeof stubFetch>, key: string) => {
  const call = fetchMock.mock.calls.find(([url, init]) => `${(init?.method ?? 'GET').toUpperCase()} ${url}` === key)
  return call ? JSON.parse((call[1] as RequestInit).body as string) : undefined
}

describe('WarningPresetsTab', () => {
  it('lists presets', async () => {
    stubFetch()
    render(<WarningPresetsTab instanceUrl="https://mastodon.example" />)
    expect(await screen.findByText('Spam')).toBeInTheDocument()
    expect(screen.getByText('Your account posted spam.')).toBeInTheDocument()
  })

  it('adds a preset', async () => {
    const fetchMock = stubFetch({ 'POST /api/warning-presets': () => jsonResponse({ preset: {} }) })
    render(<WarningPresetsTab instanceUrl="https://mastodon.example" />)
    await screen.findByText('Spam')

    const form = screen.getByRole('button', { name: 'Add preset' }).closest('form')!
    await userEvent.type(within(form).getByRole('textbox', { name: /Title/ }), 'Abuse')
    await userEvent.type(within(form).getByRole('textbox', { name: 'Warning text' }), 'Be kind.')
    await userEvent.click(within(form).getByRole('button', { name: 'Add preset' }))
    await waitFor(() => expect(bodyOf(fetchMock, 'POST /api/warning-presets')).toEqual({ title: 'Abuse', text: 'Be kind.' }))
  })

  it('edits a preset in place', async () => {
    const fetchMock = stubFetch({ 'PUT /api/warning-presets/1': () => jsonResponse({ preset: {} }) })
    render(<WarningPresetsTab instanceUrl="https://mastodon.example" />)
    await screen.findByText('Spam')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const form = screen.getByRole('button', { name: 'Save' }).closest('form')!
    const text = within(form).getByRole('textbox', { name: 'Warning text' })
    await userEvent.clear(text)
    await userEvent.type(text, 'Edited.')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(bodyOf(fetchMock, 'PUT /api/warning-presets/1')).toEqual({ title: 'Spam', text: 'Edited.' }))
  })

  it('imports pasted JSON and reports the result', async () => {
    const fetchMock = stubFetch({ 'POST /api/warning-presets/import': () => jsonResponse({ added: 1, skipped: 1 }) })
    render(<WarningPresetsTab instanceUrl="https://mastodon.example" />)
    await screen.findByText('Spam')

    await userEvent.click(screen.getByText('Import from Mastodon'))
    const json = JSON.stringify([{ title: 'A', text: 'a' }, { title: 'Spam', text: 'Your account posted spam.' }])
    await userEvent.click(screen.getByPlaceholderText('[{ "title": "…", "text": "…" }]'))
    await userEvent.paste(json)
    await userEvent.click(screen.getByRole('button', { name: 'Import presets' }))

    expect(await screen.findByText(/Imported 1 preset, skipped 1 already here/)).toBeInTheDocument()
    expect(bodyOf(fetchMock, 'POST /api/warning-presets/import')).toEqual({ presets: JSON.parse(json) })
  })

  it('rejects pasted text that is not JSON without calling the API', async () => {
    const fetchMock = stubFetch()
    render(<WarningPresetsTab instanceUrl="https://mastodon.example" />)
    await screen.findByText('Spam')

    await userEvent.click(screen.getByText('Import from Mastodon'))
    await userEvent.type(screen.getByPlaceholderText('[{ "title": "…", "text": "…" }]'), 'not json')
    await userEvent.click(screen.getByRole('button', { name: 'Import presets' }))

    expect(await screen.findByText(/not valid JSON/)).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/warning-presets/import')).toBe(false)
  })

  it('links to the Mastodon presets page', async () => {
    stubFetch()
    render(<WarningPresetsTab instanceUrl="https://mastodon.example" />)
    await screen.findByText('Spam')
    expect(screen.getByRole('link', { name: /Warning presets on Mastodon/ })).toHaveAttribute('href', 'https://mastodon.example/admin/warning_presets')
  })
})
