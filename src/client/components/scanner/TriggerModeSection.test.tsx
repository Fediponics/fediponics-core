// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { TriggerModeSection } from './TriggerModeSection.tsx'

function renderSection(overrides: Partial<{
  instanceUrl: string
  intervalEnabled: boolean
  intervalMin: number
  intervalOptions: number[]
  intervalFloorMinutes: number
  maxAccountAgeDays: number
  webhookActive: boolean
  webhookScanningLocked: boolean
  ephemeralTokenMode: boolean
  setEphemeralTokenMode: (v: boolean) => void
  automaticScanningEnabled: boolean
}> = {}) {
  const props = {
    instanceUrl: 'https://test.social',
    intervalEnabled: false,
    setIntervalEnabled: vi.fn(),
    intervalMin: 10,
    setIntervalMin: vi.fn(),
    maxAccountAgeDays: 3,
    setMaxAccountAgeDays: vi.fn(),
    webhookActive: false,
    ephemeralTokenMode: false,
    setEphemeralTokenMode: vi.fn(),
    // Scanner "on" by default in these fixtures, so the storage panel
    // stays closed unless a test is specifically exercising the
    // starts-open-on-load behavior below.
    automaticScanningEnabled: true,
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

describe('TriggerModeSection — ephemeral mode', () => {
  it('shows the ephemeral storage label', () => {
    renderSection({ ephemeralTokenMode: true })
    expect(screen.getByText('· Storage: Ephemeral (API only)')).toBeInTheDocument()
  })

  it('shows the stored-token storage label', () => {
    renderSection({ ephemeralTokenMode: false })
    expect(screen.getByText('· Storage: Stored token')).toBeInTheDocument()
  })

  it('swaps the trigger toggles for the ephemeral info panel', () => {
    renderSection({ ephemeralTokenMode: true })
    expect(screen.queryByText('Interval polling')).not.toBeInTheDocument()
    expect(screen.getByText('Ephemeral mode is on')).toBeInTheDocument()
  })
})

describe('TriggerModeSection — storage panel toggle', () => {
  it('opens the token storage section when the gear icon is clicked', async () => {
    renderSection()
    expect(screen.queryByText('Store OAuth token')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTitle('Edit token storage'))
    expect(screen.getByText('Store OAuth token')).toBeInTheDocument()
  })

  it('closes the token storage section when clicked again', async () => {
    renderSection()
    await userEvent.click(screen.getByTitle('Edit token storage'))
    await userEvent.click(screen.getByTitle('Close token storage'))
    expect(screen.queryByText('Store OAuth token')).not.toBeInTheDocument()
  })

  it('starts open when the scanner is off and storage is still the default (Store OAuth token)', () => {
    renderSection({ automaticScanningEnabled: false, ephemeralTokenMode: false })
    expect(screen.getByText('Store OAuth token')).toBeInTheDocument()
    expect(screen.getByTitle('Close token storage')).toBeInTheDocument()
  })

  it('stays closed when the scanner is off but ephemeral mode is already selected', () => {
    renderSection({ automaticScanningEnabled: false, ephemeralTokenMode: true })
    expect(screen.queryByText('Store OAuth token')).not.toBeInTheDocument()
    expect(screen.getByTitle('Edit token storage')).toBeInTheDocument()
  })

  it('stays closed when the scanner is already on, regardless of storage mode', () => {
    renderSection({ automaticScanningEnabled: true, ephemeralTokenMode: false })
    expect(screen.queryByText('Store OAuth token')).not.toBeInTheDocument()
  })
})
