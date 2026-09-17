// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DecorativeDetails } from './DecorativeTester.tsx'
import type { DecorativeBand } from '../../../shared/scanner-defaults.ts'

const BANDS: DecorativeBand[] = [
  { threshold: 90, score: 16 },
  { threshold: 70, score: 12 },
  { threshold: 50, score: 8 },
  { threshold: 30, score: 4 },
]

describe('DecorativeDetails', () => {
  it('starts collapsed, hiding the tester', () => {
    render(<DecorativeDetails bands={BANDS} />)
    expect(screen.queryByPlaceholderText(/Quick test/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Show what counts & tester/ })).toBeInTheDocument()
  })

  it('expands to show what counts and the tester on click', async () => {
    render(<DecorativeDetails bands={BANDS} />)
    await userEvent.click(screen.getByRole('button', { name: /Show what counts & tester/ }))
    expect(screen.getByText(/Fullwidth/)).toBeInTheDocument()
    expect(screen.getByPlaceholderText(/Quick test/)).toBeInTheDocument()
  })

  describe('the embedded tester', () => {
    async function openTester() {
      render(<DecorativeDetails bands={BANDS} />)
      await userEvent.click(screen.getByRole('button', { name: /Show what counts & tester/ }))
    }

    it('shows nothing until Test is clicked', async () => {
      await openTester()
      expect(screen.queryByText('Decorative:')).not.toBeInTheDocument()
    })

    it('reports the top tier for a fully decorative string', async () => {
      await openTester()
      // 𝗙𝗔𝗡𝗖𝗬 — 5 letters, 100% decorative -> 90%+ tier (+16)
      await userEvent.type(screen.getByPlaceholderText(/Quick test/), '𝗙𝗔𝗡𝗖𝗬')
      await userEvent.click(screen.getByRole('button', { name: 'Test' }))
      expect(screen.getByText(/100% \(5\/5 letters\)/)).toBeInTheDocument()
      expect(screen.getByText('tier 90%+ (+16)')).toBeInTheDocument()
    })

    it('reports a lower tier for a partially decorative string', async () => {
      await openTester()
      // "AB 𝗖𝗗𝗘" = 2 plain + 3 decorative = 60% -> 50%+ tier (+8)
      await userEvent.type(screen.getByPlaceholderText(/Quick test/), 'AB 𝗖𝗗𝗘')
      await userEvent.click(screen.getByRole('button', { name: 'Test' }))
      expect(screen.getByText(/60% \(3\/5 letters\)/)).toBeInTheDocument()
      expect(screen.getByText('tier 50%+ (+8)')).toBeInTheDocument()
    })

    it('reports too-few-letters for a short decorative string', async () => {
      await openTester()
      await userEvent.type(screen.getByPlaceholderText(/Quick test/), '𝗔𝗕')
      await userEvent.click(screen.getByRole('button', { name: 'Test' }))
      expect(screen.getByText('(too few letters to score)')).toBeInTheDocument()
    })

    it('reports no tier when below the lowest threshold', async () => {
      await openTester()
      // "ABCDE 𝗙" = 5 plain + 1 decorative = ~17%, under the 30% floor
      await userEvent.type(screen.getByPlaceholderText(/Quick test/), 'ABCDE 𝗙')
      await userEvent.click(screen.getByRole('button', { name: 'Test' }))
      expect(screen.getByText('(no tier: below the lowest threshold)')).toBeInTheDocument()
    })

    it('runs on Enter as well as the button', async () => {
      await openTester()
      await userEvent.type(screen.getByPlaceholderText(/Quick test/), 'ꜰᴀɴᴄʏ{Enter}')
      expect(screen.getByText('tier 90%+ (+16)')).toBeInTheDocument()
    })

    it('clears the previous result as soon as the input changes', async () => {
      await openTester()
      const input = screen.getByPlaceholderText(/Quick test/)
      await userEvent.type(input, '𝗙𝗔𝗡𝗖𝗬')
      await userEvent.click(screen.getByRole('button', { name: 'Test' }))
      expect(screen.getByText('Decorative:')).toBeInTheDocument()
      await userEvent.type(input, 'x')
      expect(screen.queryByText('Decorative:')).not.toBeInTheDocument()
    })
  })
})
