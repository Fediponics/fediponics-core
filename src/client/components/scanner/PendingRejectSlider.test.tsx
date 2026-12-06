// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { PendingRejectSlider } from './PendingRejectSlider.tsx'
import { toTrackPct } from './ThresholdSlider.tsx'

function renderSlider(overrides: Partial<{
  rejectEnabled: boolean; rejectThreshold: number; approveEnabled: boolean; approveThreshold: number
}> = {}) {
  const props = {
    rejectEnabled: true, rejectThreshold: 90, setRejectThreshold: vi.fn(),
    approveEnabled: true, approveThreshold: 10, setApproveThreshold: vi.fn(),
    ...overrides,
  }
  render(<PendingRejectSlider {...props} />)
  return props
}

// Drags a handle to the track position of `value` on a 1000px-wide track.
function dragTo(handle: string, value: number) {
  const el = screen.getByLabelText(`${handle} threshold`)
  const track = el.parentElement as HTMLElement
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 1000 } as DOMRect)
  el.hasPointerCapture = () => true
  fireEvent.pointerMove(el, { clientX: toTrackPct(value) * 1000, pointerId: 1 })
}

describe('PendingRejectSlider', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('splits the line into approve, no action and reject with both on', () => {
    renderSlider()
    expect(screen.getByText('Approve')).toBeInTheDocument()
    expect(screen.getByText('0–10')).toBeInTheDocument()
    expect(screen.getByText('No action')).toBeInTheDocument()
    expect(screen.getByText('11–89')).toBeInTheDocument()
    expect(screen.getByText('Reject')).toBeInTheDocument()
    expect(screen.getByText('90–100')).toBeInTheDocument()
  })

  it('shows only the reject end with approve off', () => {
    renderSlider({ approveEnabled: false })
    expect(screen.queryByText('Approve')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('approve threshold')).not.toBeInTheDocument()
    expect(screen.getByText('0–89')).toBeInTheDocument()
  })

  it('shows only the approve end with reject off', () => {
    renderSlider({ rejectEnabled: false })
    expect(screen.queryByText('Reject')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('reject threshold')).not.toBeInTheDocument()
    expect(screen.getByText('11–100')).toBeInTheDocument()
  })

  it('moves a handle to where it is dragged', () => {
    const props = renderSlider()
    dragTo('approve', 20)
    expect(props.setApproveThreshold).toHaveBeenLastCalledWith(20)
    dragTo('reject', 70)
    expect(props.setRejectThreshold).toHaveBeenLastCalledWith(70)
  })

  it('keeps approve below reject, whichever handle is dragged', () => {
    const props = renderSlider({ approveThreshold: 10, rejectThreshold: 50 })
    dragTo('approve', 80)
    expect(props.setApproveThreshold).toHaveBeenLastCalledWith(49)
    dragTo('reject', 5)
    expect(props.setRejectThreshold).toHaveBeenLastCalledWith(11)
  })

  it('lets a lone handle use the whole line', () => {
    const approveOnly = renderSlider({ rejectEnabled: false })
    dragTo('approve', 100)
    expect(approveOnly.setApproveThreshold).toHaveBeenLastCalledWith(99)
  })
})
