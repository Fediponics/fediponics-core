// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { RecentRunsPanel, recentRunsVisible } from './RecentRunsPanel.tsx'
import type { RecentScanRun } from '../../../shared/scanner-run-history.ts'

const ok: RecentScanRun = { at: '2026-12-19T09:00:00.000Z', kind: 'recent', trigger: 'interval', ok: true, checked: 5, actioned: 0, error: null }
const failed: RecentScanRun = { ...ok, at: '2026-12-19T08:55:00.000Z', ok: false, checked: 0, error: 'Mastodon API timed out after 20s' }

describe('RecentRunsPanel', () => {
  it('says so when no runs have been recorded', () => {
    render(<RecentRunsPanel runs={[]} defaultOpen />)
    expect(screen.getByText('No runs yet since the last restart.')).toBeInTheDocument()
  })

  it('starts expanded with defaultOpen', () => {
    render(<RecentRunsPanel runs={[ok]} defaultOpen />)
    expect(screen.getByText('Checked 5, actioned 0')).toBeInTheDocument()
  })

  describe('recentRunsVisible', () => {
    it('shows only after a failed run unless toggled', () => {
      expect(recentRunsVisible([ok], null)).toBe(false)
      expect(recentRunsVisible([ok, failed], null)).toBe(true)
      expect(recentRunsVisible([], null)).toBe(false)
    })

    it('follows the toggle either way', () => {
      expect(recentRunsVisible([ok], true)).toBe(true)
      expect(recentRunsVisible([ok, failed], false)).toBe(false)
    })
  })

  it('summarises the runs and failures while collapsed', () => {
    render(<RecentRunsPanel runs={[ok, failed]} />)
    expect(screen.getByText(/2 since the last restart · 1 failed/)).toBeInTheDocument()
    expect(screen.queryByText(/timed out/)).not.toBeInTheDocument()
  })

  it('lists each run with its outcome when opened', () => {
    render(<RecentRunsPanel runs={[ok, failed, { ...ok, kind: 'handles', trigger: 'webhook', checked: 1, actioned: 1 }]} />)
    fireEvent.click(screen.getByRole('button', { name: /Recent runs/ }))
    expect(screen.getByText('Checked 5, actioned 0')).toBeInTheDocument()
    expect(screen.getByText('Mastodon API timed out after 20s')).toBeInTheDocument()
    expect(screen.getByText('Named accounts · webhook')).toBeInTheDocument()
    expect(screen.getAllByLabelText('Failed')).toHaveLength(1)
  })
})
