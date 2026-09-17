// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HomoglyphDetails } from './HomoglyphTester.tsx'

describe('HomoglyphDetails', () => {
  it('starts collapsed, hiding the affected-checks list and tester', () => {
    render(<HomoglyphDetails />)
    expect(screen.queryByPlaceholderText(/Quick test/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Show affected checks & tester/ })).toBeInTheDocument()
  })

  it('expands to show the affected-checks list and tester on click', async () => {
    render(<HomoglyphDetails />)
    await userEvent.click(screen.getByRole('button', { name: /Show affected checks & tester/ }))
    expect(screen.getByText('URL in display name')).toBeInTheDocument()
    expect(screen.getByPlaceholderText(/Quick test/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Hide details/ })).toBeInTheDocument()
  })

  it('collapses again on a second click', async () => {
    render(<HomoglyphDetails />)
    const toggle = screen.getByRole('button', { name: /Show affected checks & tester/ })
    await userEvent.click(toggle)
    await userEvent.click(screen.getByRole('button', { name: /Hide details/ }))
    expect(screen.queryByPlaceholderText(/Quick test/)).not.toBeInTheDocument()
  })

  describe('the embedded tester', () => {
    async function openTester() {
      render(<HomoglyphDetails />)
      await userEvent.click(screen.getByRole('button', { name: /Show affected checks & tester/ }))
    }

    it('shows nothing until Test is clicked', async () => {
      await openTester()
      expect(screen.queryByText('Normalized:')).not.toBeInTheDocument()
    })

    it('normalizes homoglyph text and flags evasion when the Test button is clicked', async () => {
      await openTester()
      await userEvent.type(screen.getByPlaceholderText(/Quick test/), 'РayРal')
      await userEvent.click(screen.getByRole('button', { name: 'Test' }))
      expect(screen.getByText('paypal')).toBeInTheDocument()
      expect(screen.getByText('(evasion detected)')).toBeInTheDocument()
    })

    it('shows "(no change)" for plain text with no homoglyphs', async () => {
      await openTester()
      await userEvent.type(screen.getByPlaceholderText(/Quick test/), 'hello world')
      await userEvent.click(screen.getByRole('button', { name: 'Test' }))
      expect(screen.getByText('hello world')).toBeInTheDocument()
      expect(screen.getByText('(no change)')).toBeInTheDocument()
    })

    it('runs the test on Enter as well as the button click', async () => {
      await openTester()
      await userEvent.type(screen.getByPlaceholderText(/Quick test/), 'РayРal{Enter}')
      expect(screen.getByText('paypal')).toBeInTheDocument()
    })

    it('shows <em>empty</em> when testing an empty string', async () => {
      await openTester()
      await userEvent.type(screen.getByPlaceholderText(/Quick test/), 'x')
      await userEvent.clear(screen.getByPlaceholderText(/Quick test/))
      await userEvent.click(screen.getByRole('button', { name: 'Test' }))
      expect(screen.getByText('empty')).toBeInTheDocument()
    })

    it('clears the previous result as soon as the input changes', async () => {
      await openTester()
      const input = screen.getByPlaceholderText(/Quick test/)
      await userEvent.type(input, 'РayРal')
      await userEvent.click(screen.getByRole('button', { name: 'Test' }))
      expect(screen.getByText('Normalized:')).toBeInTheDocument()
      await userEvent.type(input, 'x')
      expect(screen.queryByText('Normalized:')).not.toBeInTheDocument()
    })
  })
})
