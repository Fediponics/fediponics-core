// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TimezoneSelect } from './TimezoneSelect.tsx'

describe('TimezoneSelect', () => {
  it('shows a placeholder when value is empty', () => {
    render(<TimezoneSelect value="" onChange={vi.fn()} />)
    expect(screen.getByText('Select timezone…')).toBeInTheDocument()
  })

  it('shows the current value on the closed trigger', () => {
    render(<TimezoneSelect value="America/New_York" onChange={vi.fn()} />)
    expect(screen.getByText('America/New_York')).toBeInTheDocument()
  })

  it('does not show the search input or list until opened', () => {
    render(<TimezoneSelect value="" onChange={vi.fn()} />)
    expect(screen.queryByPlaceholderText('Search timezones…')).not.toBeInTheDocument()
  })

  it('opens the list on trigger click', async () => {
    render(<TimezoneSelect value="" onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Select timezone/ }))
    expect(screen.getByPlaceholderText('Search timezones…')).toBeInTheDocument()
  })

  it('filters the timezone list as the user types', async () => {
    render(<TimezoneSelect value="" onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Select timezone/ }))
    await userEvent.type(screen.getByPlaceholderText('Search timezones…'), 'America/Chicago')
    expect(screen.getByRole('button', { name: 'America/Chicago' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Europe/London' })).not.toBeInTheDocument()
  })

  it('shows a no-matches message for a filter with no results', async () => {
    render(<TimezoneSelect value="" onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Select timezone/ }))
    await userEvent.type(screen.getByPlaceholderText('Search timezones…'), 'Not_A_Real_Zone_ZZZ')
    expect(screen.getByText('No matching timezones')).toBeInTheDocument()
  })

  it('calls onChange and closes the list when a timezone is selected', async () => {
    const onChange = vi.fn()
    render(<TimezoneSelect value="" onChange={onChange} />)
    await userEvent.click(screen.getByRole('button', { name: /Select timezone/ }))
    await userEvent.type(screen.getByPlaceholderText('Search timezones…'), 'America/Chicago')
    await userEvent.click(screen.getByRole('button', { name: 'America/Chicago' }))
    expect(onChange).toHaveBeenCalledWith('America/Chicago')
    expect(screen.queryByPlaceholderText('Search timezones…')).not.toBeInTheDocument()
  })

  it('closes the list when clicking outside', async () => {
    render(
      <div>
        <div data-testid="outside">outside</div>
        <TimezoneSelect value="" onChange={vi.fn()} />
      </div>
    )
    await userEvent.click(screen.getByRole('button', { name: /Select timezone/ }))
    expect(screen.getByPlaceholderText('Search timezones…')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('outside'))
    expect(screen.queryByPlaceholderText('Search timezones…')).not.toBeInTheDocument()
  })

  it('toggles closed when the trigger is clicked again', async () => {
    render(<TimezoneSelect value="" onChange={vi.fn()} />)
    const trigger = screen.getByRole('button', { name: /Select timezone/ })
    await userEvent.click(trigger)
    expect(screen.getByPlaceholderText('Search timezones…')).toBeInTheDocument()
    await userEvent.click(trigger)
    expect(screen.queryByPlaceholderText('Search timezones…')).not.toBeInTheDocument()
  })
})
