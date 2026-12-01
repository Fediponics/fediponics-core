// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import SharedSignalsStatus from './SharedSignalsStatus.tsx'

afterEach(() => vi.unstubAllGlobals())

function stubStatus(body: unknown, ok = true) {
  const fetchMock = vi.fn(async () => ({ ok, json: async () => body }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('SharedSignalsStatus', () => {
  it('renders nothing without a key, as in the hosted build', async () => {
    const fetchMock = stubStatus({ configured: false, calls: {} })
    const { container } = render(<SharedSignalsStatus />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when the status can\'t be read', async () => {
    const fetchMock = stubStatus({}, false)
    const { container } = render(<SharedSignalsStatus />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('shows working scoring and a contribution waiting for approval', async () => {
    stubStatus({
      configured: true,
      calls: {
        score: { at: Date.now(), ok: true, code: null, error: null },
        actioned: { at: Date.now(), ok: false, code: 'not_approved', error: 'This organization is not yet approved' },
      },
    })
    render(<SharedSignalsStatus />)
    expect(await screen.findByText(/Sign-ups are scored against shared signals/)).toBeInTheDocument()
    expect(screen.getByText(/Waiting for Fediponics to approve contributions/)).toBeInTheDocument()
  })

  it('explains a refusal, and falls back to the API\'s own message', async () => {
    stubStatus({
      configured: true,
      calls: { score: { at: Date.now(), ok: false, code: 'domain_mismatch', error: 'x' }, actioned: { at: Date.now(), ok: false, code: null, error: 'HTTP 502' } },
    })
    render(<SharedSignalsStatus />)
    expect(await screen.findByText(/different instance than INSTANCE_DOMAIN/)).toBeInTheDocument()
    expect(screen.getByText(/HTTP 502/)).toBeInTheDocument()
  })

  it('says when nothing has been tried yet', async () => {
    stubStatus({ configured: true, calls: {} })
    render(<SharedSignalsStatus />)
    expect((await screen.findAllByText(/not tried since the server started/)).length).toBe(2)
  })
})
