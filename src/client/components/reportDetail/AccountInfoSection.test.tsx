// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AccountInfoSection from './AccountInfoSection.tsx'
import type { AccountDetail, ImageSettings } from './types.ts'

function account(overrides: Partial<AccountDetail> = {}): AccountDetail {
  return {
    id: '1',
    username: 'alice',
    domain: null,
    created_at: '2025-01-15T00:00:00.000Z',
    suspended: false,
    silenced: false,
    disabled: false,
    role: null,
    account: {
      display_name: '',
      locked: false,
      bot: false,
      created_at: '2025-01-15T00:00:00.000Z',
      note: '',
      url: 'https://test.social/@alice',
      avatar: 'https://test.social/avatar.png',
      avatar_static: 'https://test.social/avatar_static.png',
      header: '',
      header_static: '',
      followers_count: 12,
      following_count: 34,
      statuses_count: 567,
      last_status_at: null,
      fields: [],
    },
    ...overrides,
  }
}

function renderSection(overrides: Partial<{
  label: string
  account: AccountDetail
  imageSettings: Record<string, ImageSettings>
  toggleImageSetting: (id: string, setting: 'grayscale') => void
  pageBlurLevel: number
}> = {}) {
  const props = {
    label: 'Target account',
    account: account(),
    imageSettings: {},
    toggleImageSetting: vi.fn(),
    pageBlurLevel: 0,
    ...overrides,
  }
  const utils = render(<AccountInfoSection {...props} />)
  return { ...utils, ...props }
}

describe('AccountInfoSection', () => {
  it('shows the section label', () => {
    renderSection({ label: 'Reported account' })
    expect(screen.getByText('Reported account')).toBeInTheDocument()
  })

  it('falls back to username when display_name is empty', () => {
    renderSection({ account: account({ account: { ...account().account, display_name: '' } }) })
    expect(screen.getByText('alice')).toBeInTheDocument()
  })

  it('prefers display_name when present', () => {
    renderSection({ account: account({ account: { ...account().account, display_name: 'Alice A.' } }) })
    expect(screen.getByText('Alice A.')).toBeInTheDocument()
  })

  it('shows @username without a domain suffix when domain is null', () => {
    renderSection({ account: account({ username: 'alice', domain: null }) })
    expect(screen.getByText('@alice')).toBeInTheDocument()
  })

  it('shows @username@domain when domain is present', () => {
    renderSection({ account: account({ username: 'alice', domain: 'remote.social' }) })
    expect(screen.getByText('@alice@remote.social')).toBeInTheDocument()
  })

  it('formats follower/following/post counts', () => {
    renderSection({ account: account({ account: { ...account().account, followers_count: 1234, following_count: 56, statuses_count: 7 } }) })
    expect(screen.getByText('1,234')).toBeInTheDocument()
    expect(screen.getByText('56')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
  })

  it('shows the note when present', () => {
    renderSection({ account: account({ account: { ...account().account, note: 'A bio here' } }) })
    expect(screen.getByText('A bio here')).toBeInTheDocument()
  })

  it('omits the note paragraph when empty', () => {
    renderSection({ account: account({ account: { ...account().account, note: '' } }) })
    expect(screen.queryByText('A bio here')).not.toBeInTheDocument()
  })

  it('shows locked/bot/suspended/silenced/disabled indicators when set', () => {
    renderSection({
      account: account({
        suspended: true,
        silenced: true,
        disabled: true,
        account: { ...account().account, locked: true, bot: true },
      }),
    })
    expect(screen.getByText('Account is locked')).toBeInTheDocument()
    expect(screen.getByText('Bot account')).toBeInTheDocument()
    expect(screen.getByText('Account suspended')).toBeInTheDocument()
    expect(screen.getByText('Account silenced')).toBeInTheDocument()
    expect(screen.getByText('Account disabled')).toBeInTheDocument()
  })

  it('omits all status indicators when nothing is set', () => {
    renderSection()
    expect(screen.queryByText('Account is locked')).not.toBeInTheDocument()
    expect(screen.queryByText('Bot account')).not.toBeInTheDocument()
    expect(screen.queryByText('Account suspended')).not.toBeInTheDocument()
    expect(screen.queryByText('Account silenced')).not.toBeInTheDocument()
    expect(screen.queryByText('Account disabled')).not.toBeInTheDocument()
  })

  it('shows the role badge with its color when a role is set', () => {
    renderSection({ account: account({ role: { id: '1', name: 'Moderator', color: '#ff0000', highlighted: true } }) })
    const badge = screen.getByText('Moderator')
    expect(badge).toBeInTheDocument()
    expect(badge.style.backgroundColor).toBe('rgb(255, 0, 0)')
  })

  it('omits the role badge when no role is set', () => {
    renderSection({ account: account({ role: null }) })
    expect(screen.queryByText('Moderator')).not.toBeInTheDocument()
  })

  it('defaults to grayscale ("B&W") when no imageSettings entry exists for the avatar', () => {
    renderSection({ imageSettings: {} })
    expect(screen.getByTitle('Click to show color')).toHaveTextContent('B&W')
  })

  it('shows "Color" toggle label when grayscale is off for this avatar', () => {
    renderSection({ imageSettings: { 'avatar-1': { grayscale: false } } })
    expect(screen.getByTitle('Click to grayscale')).toHaveTextContent('Color')
  })

  it('calls toggleImageSetting with the avatar id when the toggle button is clicked', async () => {
    const { toggleImageSetting } = renderSection({ account: account({ id: '42' }) })
    await userEvent.click(screen.getByTitle('Click to show color'))
    expect(toggleImageSetting).toHaveBeenCalledWith('avatar-42', 'grayscale')
  })
})
