import { describe, it, expect } from 'vitest'
import {
  INSTANCE_COLOR_PALETTE,
  defaultColorForInstance,
  resolveInstanceColor,
  contrastTextColor,
} from './instanceColors.js'

describe('INSTANCE_COLOR_PALETTE', () => {
  it('contains exactly 30 entries', () => {
    expect(INSTANCE_COLOR_PALETTE).toHaveLength(30)
  })

  it('contains only valid lowercase #rrggbb hex strings', () => {
    for (const c of INSTANCE_COLOR_PALETTE) {
      expect(c).toMatch(/^#[0-9a-f]{6}$/)
    }
  })

  it('contains no duplicates', () => {
    expect(new Set(INSTANCE_COLOR_PALETTE).size).toBe(INSTANCE_COLOR_PALETTE.length)
  })
})

describe('defaultColorForInstance', () => {
  it('returns a color from the palette', () => {
    expect(INSTANCE_COLOR_PALETTE).toContain(defaultColorForInstance('https://mastodon.social'))
  })

  it('is deterministic for the same hostname', () => {
    const a = defaultColorForInstance('https://mastodon.social')
    const b = defaultColorForInstance('https://mastodon.social')
    expect(a).toBe(b)
  })

  it('ignores scheme, path, and trailing slash (hashes the hostname)', () => {
    const base = defaultColorForInstance('https://mastodon.social')
    expect(defaultColorForInstance('http://mastodon.social')).toBe(base)
    expect(defaultColorForInstance('https://mastodon.social/')).toBe(base)
    expect(defaultColorForInstance('https://mastodon.social/users/foo')).toBe(base)
  })

  it('produces different colors for clearly different hostnames', () => {
    // Not strictly guaranteed by a hash, but verifies the function actually
    // varies across inputs (would catch a bug like "always returns palette[0]").
    const hosts = ['mastodon.social', 'fosstodon.org', 'hachyderm.io', 'mas.to', 'infosec.exchange']
    const colors = new Set(hosts.map(h => defaultColorForInstance(`https://${h}`)))
    expect(colors.size).toBeGreaterThan(1)
  })

  it('falls back to the raw string when URL parsing fails', () => {
    // Should not throw on a malformed input.
    expect(() => defaultColorForInstance('not a url')).not.toThrow()
    expect(INSTANCE_COLOR_PALETTE).toContain(defaultColorForInstance('not a url'))
  })
})

describe('resolveInstanceColor', () => {
  it('returns the stored color when present', () => {
    expect(resolveInstanceColor('https://mastodon.social', '#abcdef')).toBe('#abcdef')
  })

  it('falls back to the deterministic default when stored is null', () => {
    expect(resolveInstanceColor('https://mastodon.social', null))
      .toBe(defaultColorForInstance('https://mastodon.social'))
  })

  it('falls back to the deterministic default when stored is undefined', () => {
    expect(resolveInstanceColor('https://mastodon.social', undefined))
      .toBe(defaultColorForInstance('https://mastodon.social'))
  })
})

describe('contrastTextColor', () => {
  it('returns white on the saturated dark/mid palette colors', () => {
    const darkBackgrounds = [
      '#ef4444', // red-500
      '#854d0e', // brown
      '#15803d', // forest
      '#3b82f6', // blue-500
      '#6366f1', // indigo-500
      '#8b5cf6', // violet-500 — the perception case that motivated bumping the threshold
      '#5b21b6', // deep violet
      '#a855f7', // purple-500
      '#be185d', // raspberry
      '#ec4899', // pink-500
      '#f43f5e', // rose-500
    ]
    for (const bg of darkBackgrounds) {
      expect(contrastTextColor(bg)).toBe('#ffffff')
    }
  })

  it('returns dark text on the light palette colors', () => {
    const lightBackgrounds = [
      '#eab308', // yellow-500
      '#84cc16', // lime-500
      '#a3e635', // lime-400
      '#4ade80', // green-400
      '#2dd4bf', // teal-400
      '#c084fc', // purple-400
      '#f472b6', // pink-400
      '#fb7185', // rose-400
    ]
    for (const bg of lightBackgrounds) {
      expect(contrastTextColor(bg)).toBe('#111827')
    }
  })

  it('returns white for pure black and dark for pure white', () => {
    expect(contrastTextColor('#000000')).toBe('#ffffff')
    expect(contrastTextColor('#ffffff')).toBe('#111827')
  })

  it('returns white for malformed input (defensive default)', () => {
    expect(contrastTextColor('not-a-hex')).toBe('#ffffff')
  })
})
