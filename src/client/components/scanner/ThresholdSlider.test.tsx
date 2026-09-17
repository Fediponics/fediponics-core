// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ThresholdSlider } from './ThresholdSlider.tsx'

function renderSlider(overrides: Partial<{
  silenceThreshold: number; silenceEnabled: boolean
  freezeThreshold: number; freezeEnabled: boolean
  suspendThreshold: number; suspendEnabled: boolean
}> = {}) {
  const props = {
    silenceThreshold: 50, setSilenceThreshold: vi.fn(), silenceEnabled: true,
    freezeThreshold: 75, setFreezeThreshold: vi.fn(), freezeEnabled: true,
    suspendThreshold: 90, setSuspendThreshold: vi.fn(), suspendEnabled: true,
    ...overrides,
  }
  return render(<ThresholdSlider {...props} />)
}

describe('ThresholdSlider', () => {
  it('shows a single "No action" zone spanning 0-100 when all actions are disabled', () => {
    renderSlider({ silenceEnabled: false, freezeEnabled: false, suspendEnabled: false })
    expect(screen.getByText('No action')).toBeInTheDocument()
    expect(screen.getByText('0–100')).toBeInTheDocument()
    expect(screen.queryByText('Silence')).not.toBeInTheDocument()
    expect(screen.queryByText('Freeze')).not.toBeInTheDocument()
    expect(screen.queryByText('Suspend')).not.toBeInTheDocument()
  })

  it('shows all four zones with correct ranges when all actions are enabled', () => {
    renderSlider({ silenceThreshold: 50, freezeThreshold: 75, suspendThreshold: 90 })
    expect(screen.getByText('No action')).toBeInTheDocument()
    expect(screen.getByText('0–49')).toBeInTheDocument()
    expect(screen.getByText('Silence')).toBeInTheDocument()
    expect(screen.getByText('50–74')).toBeInTheDocument()
    expect(screen.getByText('Freeze')).toBeInTheDocument()
    expect(screen.getByText('75–89')).toBeInTheDocument()
    expect(screen.getByText('Suspend')).toBeInTheDocument()
    expect(screen.getByText('90–100')).toBeInTheDocument()
  })

  it('skips a disabled action\'s zone entirely (e.g. freeze disabled)', () => {
    renderSlider({ freezeEnabled: false })
    expect(screen.getByText('Silence')).toBeInTheDocument()
    expect(screen.getByText('Suspend')).toBeInTheDocument()
    expect(screen.queryByText('Freeze')).not.toBeInTheDocument()
    // With freeze skipped, silence's zone should run straight to suspend's threshold.
    expect(screen.getByText('50–89')).toBeInTheDocument()
  })

  it('shows only the suspend zone when silence and freeze are both disabled', () => {
    renderSlider({ silenceEnabled: false, freezeEnabled: false, suspendThreshold: 90 })
    expect(screen.getByText('No action')).toBeInTheDocument()
    expect(screen.getByText('0–89')).toBeInTheDocument()
    expect(screen.getByText('Suspend')).toBeInTheDocument()
    expect(screen.getByText('90–100')).toBeInTheDocument()
  })

  it('labels each active handle with its threshold value', () => {
    renderSlider({ silenceThreshold: 55, freezeThreshold: 78, suspendThreshold: 95 })
    expect(screen.getByText('55')).toBeInTheDocument()
    expect(screen.getByText('78')).toBeInTheDocument()
    expect(screen.getByText('95')).toBeInTheDocument()
  })

  it('shows the fixed 0 and 100 endpoint labels', () => {
    renderSlider()
    expect(screen.getByText('0')).toBeInTheDocument()
    expect(screen.getByText('100')).toBeInTheDocument()
  })
})
