// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ZoneLabels, type ZoneLabel } from './ZoneLabels.tsx'

const zone = (label: string, left: number, width: number): ZoneLabel =>
  ({ key: label, label, range: `${left}–${left + width}`, color: '#000', left, width })

// jsdom has no layout: place each label at a fixed [left, right] in px.
function layOut(boxes: Record<string, [number, number]>) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = Object.entries(boxes).find(([label]) => this.firstElementChild?.textContent === label)?.[1] ?? [0, 0]
    return { left: box[0], right: box[1], top: 0, bottom: 0, width: box[1] - box[0], height: 0, x: box[0], y: 0, toJSON: () => ({}) }
  })
}

const labelBox = (label: string) => screen.getByText(label).parentElement as HTMLElement

describe('ZoneLabels', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('pins the first label to the left end and the last to the right, so a narrow end zone reads in full', () => {
    render(<ZoneLabels zones={[zone('Approve', 0, 3), zone('No action', 3, 80), zone('Reject', 83, 17)]} />)
    expect(labelBox('Approve').style.left).toBe('0px')
    expect(labelBox('Reject').style.right).toBe('0px')
    expect(labelBox('No action').style.left).toBe('43%')
    expect(screen.getByText('0–3')).toBeInTheDocument()
  })

  it('centres a lone zone', () => {
    render(<ZoneLabels zones={[zone('No action', 0, 100)]} />)
    expect(labelBox('No action').style.left).toBe('50%')
  })

  it('hides a middle label that would overlap an end label', () => {
    layOut({ Approve: [0, 50], 'No action': [40, 90], Reject: [300, 350] })
    render(<ZoneLabels zones={[zone('Approve', 0, 40), zone('No action', 40, 20), zone('Reject', 60, 40)]} />)
    expect(labelBox('No action').style.visibility).toBe('hidden')
    expect(labelBox('Approve').style.visibility).toBe('')
    expect(labelBox('Reject').style.visibility).toBe('')
  })

  it('keeps middle labels that fit, and hides only the one that collides with its neighbour', () => {
    layOut({ 'No action': [0, 50], Silence: [100, 140], Freeze: [142, 180], Suspend: [300, 350] })
    render(<ZoneLabels zones={[zone('No action', 0, 30), zone('Silence', 30, 10), zone('Freeze', 40, 10), zone('Suspend', 50, 50)]} />)
    expect(labelBox('Silence').style.visibility).toBe('')
    expect(labelBox('Freeze').style.visibility).toBe('hidden')
  })
})
