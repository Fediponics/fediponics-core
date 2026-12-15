import { describe, it, expect } from 'vitest'
import { parseBlurLevel } from './BlurLevelControl.tsx'

describe('parseBlurLevel', () => {
  it('reads a stored level', () => {
    expect(parseBlurLevel('0')).toBe(0)
    expect(parseBlurLevel('7')).toBe(7)
  })

  it('falls back to 10 when missing or not a number', () => {
    expect(parseBlurLevel(null)).toBe(10)
    expect(parseBlurLevel('')).toBe(10)
    expect(parseBlurLevel('abc')).toBe(10)
    expect(parseBlurLevel('NaN')).toBe(10)
  })

  it('clamps to the slider range', () => {
    expect(parseBlurLevel('-5')).toBe(0)
    expect(parseBlurLevel('99')).toBe(20)
  })
})
