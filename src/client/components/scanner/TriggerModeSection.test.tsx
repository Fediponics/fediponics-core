// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { TriggerModeSection } from './TriggerModeSection.tsx'

function renderSection(overrides: Partial<{
  intervalEnabled: boolean
  intervalMin: number
  intervalOptions: number[]
  intervalFloorMinutes: number
  maxAccountAgeDays: number
  webhookActive: boolean
  webhookScanningLocked: boolean
  ephemeralTokenMode: boolean
}> = {}) {
  const props = {
    intervalEnabled: false,
    setIntervalEnabled: vi.fn(),
    intervalMin: 10,
    setIntervalMin: vi.fn(),
    maxAccountAgeDays: 3,
    setMaxAccountAgeDays: vi.fn(),
    webhookActive: false,
    ephemeralTokenMode: false,
    ...overrides,
  }
  const utils = render(
    <MemoryRouter>
      <TriggerModeSection {...props} />
    </MemoryRouter>
  )
  return { ...utils, ...props }
}

describe('TriggerModeSection — interval polling', () => {
  it('shows "Interval polling" and toggles it on click', async () => {
    const { setIntervalEnabled } = renderSection({ intervalEnabled: false })
    expect(screen.getByText('Interval polling')).toBeInTheDocument()
    const [intervalToggle] = screen.getAllByRole('button', { name: '' })
    await userEvent.click(intervalToggle)
    expect(setIntervalEnabled).toHaveBeenCalledWith(true)
  })

  it('shows interval/max-age selects only when enabled', () => {
    renderSection({ intervalEnabled: false })
    expect(screen.queryByText('Every')).not.toBeInTheDocument()

    renderSection({ intervalEnabled: true })
    expect(screen.getByText('Every')).toBeInTheDocument()
    expect(screen.getByText('Max age')).toBeInTheDocument()
  })

  it('calls setIntervalMin with a number when an option is picked from the interval dropdown', async () => {
    const { setIntervalMin } = renderSection({ intervalEnabled: true, intervalMin: 10, intervalOptions: [5, 10, 15, 20] })
    await userEvent.click(screen.getByRole('button', { name: /10 min/ }))
    await userEvent.click(screen.getByRole('button', { name: '20 min' }))
    expect(setIntervalMin).toHaveBeenCalledWith(20)
  })

  it('calls setMaxAccountAgeDays with a number when an option is picked from the max-age dropdown', async () => {
    const { setMaxAccountAgeDays } = renderSection({ intervalEnabled: true, maxAccountAgeDays: 3 })
    await userEvent.click(screen.getByRole('button', { name: /3 days/ }))
    await userEvent.click(screen.getByRole('button', { name: '7 days' }))
    expect(setMaxAccountAgeDays).toHaveBeenCalledWith(7)
  })

  it('pluralizes "1 day" (singular) on the max-age dropdown', async () => {
    renderSection({ intervalEnabled: true, maxAccountAgeDays: 1 })
    expect(screen.getByRole('button', { name: /1 day\b/ })).toBeInTheDocument()
  })
})

describe('TriggerModeSection — interval dropdown locking', () => {
  it('shows every option, disabling ones below the plan\'s floor rather than hiding them', async () => {
    renderSection({ intervalEnabled: true, intervalMin: 60, intervalOptions: [5, 15, 60], intervalFloorMinutes: 60 })
    await userEvent.click(screen.getByRole('button', { name: /60 min/ }))
    expect(screen.getByRole('button', { name: '5 min' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '15 min' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '60 min' })).not.toBeDisabled()
  })

  it('does not call setIntervalMin when a locked option is clicked', async () => {
    const { setIntervalMin } = renderSection({ intervalEnabled: true, intervalMin: 60, intervalOptions: [5, 60], intervalFloorMinutes: 60 })
    await userEvent.click(screen.getByRole('button', { name: /60 min/ }))
    await userEvent.click(screen.getByRole('button', { name: '5 min' }))
    expect(setIntervalMin).not.toHaveBeenCalled()
  })

  it('shows an upgrade note when any option is locked', async () => {
    renderSection({ intervalEnabled: true, intervalMin: 60, intervalOptions: [5, 60], intervalFloorMinutes: 60 })
    await userEvent.click(screen.getByRole('button', { name: /60 min/ }))
    expect(screen.getByText(/Faster intervals require a plan upgrade/)).toBeInTheDocument()
  })

  it('shows no upgrade note when the plan allows every option', async () => {
    renderSection({ intervalEnabled: true, intervalMin: 5, intervalOptions: [5, 60], intervalFloorMinutes: 1 })
    await userEvent.click(screen.getByRole('button', { name: /5 min/ }))
    expect(screen.queryByText(/Faster intervals require a plan upgrade/)).not.toBeInTheDocument()
  })
})

describe('TriggerModeSection — webhook status', () => {
  it('shows a "Not configured" status and a link to Settings when inactive', () => {
    renderSection({ webhookActive: false })
    expect(screen.getByText(/Not configured/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings')
  })

  it('shows a "Connected" status when active', () => {
    renderSection({ webhookActive: true })
    expect(screen.getByText(/Connected/)).toBeInTheDocument()
  })

  it('shows a locked note instead of the status/link when webhook scanning is not on the current plan', () => {
    renderSection({ webhookScanningLocked: true })
    expect(screen.getByText(/isn't available on your plan/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument()
    // Never names a specific tier — see PlanLockedNote's own doc comment.
    expect(screen.queryByText(/Standard|Premium/)).not.toBeInTheDocument()
  })

  it('shows the normal status/link (not the locked note) when webhook scanning is on the current plan', () => {
    renderSection({ webhookScanningLocked: false })
    expect(screen.queryByText(/isn't available on your plan/)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument()
  })
})

describe('TriggerModeSection — token storage', () => {
  it("shows the instance's token storage and what it means for the scanner, with a link to change it", () => {
    renderSection({ ephemeralTokenMode: false })
    const note = screen.getByTestId('token-storage-note')
    expect(note).toHaveTextContent('Stored token')
    expect(note).toHaveTextContent('scheduled and webhook scans keep running')
    expect(screen.getByRole('link', { name: 'Change in Settings' })).toHaveAttribute('href', '/settings')
    expect(screen.getByRole('link', { name: 'API' })).toHaveAttribute('href', '/bot-scanner-api')
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('in Ephemeral mode, says only manual and API scans run, and swaps the triggers for the API info', () => {
    renderSection({ ephemeralTokenMode: true })
    expect(screen.getByTestId('token-storage-note')).toHaveTextContent('Ephemeral (API only)')
    expect(screen.getByTestId('token-storage-note')).toHaveTextContent('Scheduled and webhook scans are off')
    expect(screen.queryByText('Interval polling')).not.toBeInTheDocument()
    expect(screen.getByText('Ephemeral mode is on')).toBeInTheDocument()
  })
})
