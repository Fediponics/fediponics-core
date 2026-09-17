// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ScoreBadge, ActionBadge, AccountStatusBadges, ReasonsPanel } from './Badges.tsx'

describe('ScoreBadge', () => {
  it.each([95, 80, 70, 60, 50, 40, 10])('renders the numeric score value for %i', (score) => {
    render(<ScoreBadge score={score} />)
    expect(screen.getByText(String(score))).toBeInTheDocument()
  })

  it('uses the red tier at and above 80', () => {
    render(<ScoreBadge score={80} />)
    expect(screen.getByText('80')).toHaveClass('bg-red-100')
  })

  it('uses the orange tier from 60 up to (not including) 80', () => {
    render(<ScoreBadge score={65} />)
    expect(screen.getByText('65')).toHaveClass('bg-orange-100')
  })

  it('uses the yellow tier from 40 up to (not including) 60', () => {
    render(<ScoreBadge score={45} />)
    expect(screen.getByText('45')).toHaveClass('bg-yellow-100')
  })

  it('uses the green tier below 40', () => {
    render(<ScoreBadge score={5} />)
    expect(screen.getByText('5')).toHaveClass('bg-green-100')
  })
})

describe('ActionBadge', () => {
  it.each([
    ['suspended', 'Suspend'],
    ['frozen', 'Freeze'],
    ['silenced', 'Silence/Limit'],
    ['sensitized', 'Sensitive'],
    ['unsuspended', 'Unsuspend'],
    ['unsilenced', 'Unsilence'],
    ['approved', 'Approve'],
    ['rejected', 'Reject'],
    ['none', 'No action'],
  ] as const)('renders the label for action=%s', (action, label) => {
    render(<ActionBadge action={action} />)
    expect(screen.getByText(label)).toBeInTheDocument()
  })

  it('prefixes actionable labels with "Would " in dry-run mode', () => {
    render(<ActionBadge action="suspended" dry />)
    expect(screen.getByText('Would Suspend')).toBeInTheDocument()
  })

  it('does not prefix non-actionable labels (e.g. sensitized) in dry-run mode', () => {
    render(<ActionBadge action="sensitized" dry />)
    expect(screen.getByText('Sensitive')).toBeInTheDocument()
  })

  it('uses a dashed ring style in dry-run mode', () => {
    render(<ActionBadge action="silenced" dry />)
    expect(screen.getByText('Would Silence/Limit')).toHaveClass('ring-dashed')
  })
})

describe('AccountStatusBadges', () => {
  it('shows "status unknown" when status is null', () => {
    render(<AccountStatusBadges status={null} />)
    expect(screen.getByText('status unknown')).toBeInTheDocument()
  })

  it('shows "Active" by default for a clean status', () => {
    render(<AccountStatusBadges status={{ suspended: false, silenced: false, disabled: false, approved: true, confirmed: true }} />)
    expect(screen.getByText('Active')).toBeInTheDocument()
  })

  it('hides the "Active" badge when hideActive is set', () => {
    render(<AccountStatusBadges status={{ suspended: false, silenced: false, disabled: false, approved: true, confirmed: true }} hideActive />)
    expect(screen.queryByText('Active')).not.toBeInTheDocument()
  })

  it('shows all applicable badges for a fully-flagged account', () => {
    render(<AccountStatusBadges status={{ suspended: true, silenced: true, disabled: true, approved: false, confirmed: false }} />)
    expect(screen.getByText('Suspended')).toBeInTheDocument()
    expect(screen.getByText('Silenced/Limited')).toBeInTheDocument()
    expect(screen.getByText('Disabled/Frozen')).toBeInTheDocument()
    expect(screen.getByText('Pending')).toBeInTheDocument()
    expect(screen.getByText('Unconfirmed')).toBeInTheDocument()
    expect(screen.queryByText('Active')).not.toBeInTheDocument()
  })

  it('shows only Pending for an unapproved-but-otherwise-clean account', () => {
    render(<AccountStatusBadges status={{ suspended: false, silenced: false, disabled: false, approved: false, confirmed: true }} />)
    expect(screen.getByText('Pending')).toBeInTheDocument()
    expect(screen.queryByText('Active')).not.toBeInTheDocument()
  })
})

describe('ReasonsPanel', () => {
  it('shows a zero count and fallback text with no reasons', () => {
    render(<ReasonsPanel reasons={[]} />)
    expect(screen.getByText('Signals detected (0):')).toBeInTheDocument()
    expect(screen.getByText('No specific signals flagged.')).toBeInTheDocument()
  })

  it('lists each reason', () => {
    render(<ReasonsPanel reasons={['reason one', 'reason two']} />)
    expect(screen.getByText('reason one')).toBeInTheDocument()
    expect(screen.getByText('reason two')).toBeInTheDocument()
    expect(screen.getByText('Signals detected (2):')).toBeInTheDocument()
  })

  it('does not show the raw score when it is 100 or below', () => {
    render(<ReasonsPanel reasons={['x']} rawScore={100} />)
    expect(screen.queryByText(/raw score/)).not.toBeInTheDocument()
  })

  it('shows the raw score in parentheses when it exceeds 100', () => {
    render(<ReasonsPanel reasons={['x']} rawScore={140} />)
    expect(screen.getByText(/raw score: 140/)).toBeInTheDocument()
  })

  it('omits the raw score entirely when undefined', () => {
    render(<ReasonsPanel reasons={['x']} />)
    expect(screen.queryByText(/raw score/)).not.toBeInTheDocument()
  })
})
