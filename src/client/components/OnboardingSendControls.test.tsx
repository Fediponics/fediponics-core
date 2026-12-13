// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OnboardingSendControls } from './OnboardingSendControls.tsx'
import type { OnboardingTokenInfo } from './OnboardingKeySection.tsx'

afterEach(() => vi.unstubAllGlobals())

const baseConfig: OnboardingTokenInfo & { enabled: boolean } = {
  enabled: true, current_token_id: '1', preferred_token_id: null, chosen_username: null, chosen_state: 'ok', username: 'alice', available: [], releases_on_switch: false,
  last_send_warning: null, last_budget_warning: null,
  quiet_hours_start: null, quiet_hours_end: null, quiet_hours_tz: null, max_posts_per_hour: null, instance_ephemeral: false,
}

describe('OnboardingSendControls', () => {
  it('sends null quiet hours when the toggle is off, and the entered cap', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve({ ok: true, json: async () => baseConfig }))
    vi.stubGlobal('fetch', fetchMock)
    render(<OnboardingSendControls config={baseConfig} onSaved={() => {}} />)

    await userEvent.click(screen.getByRole('button', { name: /send controls/i }))
    const number = screen.getByRole('spinbutton')
    await userEvent.clear(number)
    await userEvent.type(number, '25')
    await userEvent.click(screen.getByRole('button', { name: /save send controls/i }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
    expect(body).toMatchObject({ quiet_hours_start: null, quiet_hours_end: null, max_posts_per_hour: 25 })
  })

  it('sends the quiet-hours window when enabled', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve({ ok: true, json: async () => baseConfig }))
    vi.stubGlobal('fetch', fetchMock)
    render(<OnboardingSendControls config={baseConfig} onSaved={() => {}} />)

    await userEvent.click(screen.getByRole('button', { name: /send controls/i }))
    await userEvent.click(screen.getByLabelText(/hold sends during quiet hours/i))
    await userEvent.click(screen.getByRole('button', { name: /save send controls/i }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
    expect(body.quiet_hours_start).toBe(22)
    expect(body.quiet_hours_end).toBe(7)
  })
})
