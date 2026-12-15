// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ScoringTestsSection } from './ScoringTestsSection.tsx'
import { useScannerFormState } from './useScannerFormState.ts'
import { DEFAULT_SUSPICIOUS_TLDS, DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_KEYWORD_LISTS, DEFAULT_COMMON_PROVIDERS } from '../../../shared/scanner-defaults.ts'

afterEach(() => vi.unstubAllGlobals())

function Harness({ ipqsCount = 11, customListsLocked }: { ipqsCount?: number; customListsLocked?: boolean }) {
  const state = useScannerFormState()
  return <ScoringTestsSection {...state} ipqsCount={ipqsCount} customListsLocked={customListsLocked} />
}

function renderSection(ipqsCount = 11) {
  return render(<Harness ipqsCount={ipqsCount} />)
}

// Toggle buttons render with no text/aria-label, but always sit as the first
// child of a "flex items-start ..." row alongside the signal's label text.
function toggleFor(labelText: string): HTMLElement {
  const label = screen.getByText(labelText)
  const row = label.closest('.flex.items-start')
  if (!row) throw new Error(`no toggle row found for "${labelText}"`)
  return within(row as HTMLElement).getAllByRole('button')[0]
}

// [on, off] from each section header's "N on, M off" summary.
function sectionCounts(container: HTMLElement): [number, number][] {
  return [...container.querySelectorAll('[title$=" off"]')].map((el) => {
    const [, on, off] = /^(\d+) on, (\d+) off$/.exec(el.getAttribute('title')!)!
    return [Number(on), Number(off)]
  })
}
function headerCount(title: string): [number, number] {
  const header = screen.getByRole('button', { name: new RegExp(title) })
  return sectionCounts(header)[0]
}

function expandSection(title: string) {
  return userEvent.click(screen.getByRole('button', { name: new RegExp(title) }))
}

describe('ScoringTestsSection — header and filter', () => {
  it('shows a total equal to the section counts plus the vendor checks', () => {
    const { container } = renderSection(12)
    const total = Number(container.querySelector('span.text-gray-300.normal-case')!.textContent)
    const sections = sectionCounts(container).map(([on, off]) => on + off)
    expect(sections).toHaveLength(11)
    expect(total).toBe(sections.reduce((a, b) => a + b, 0) + 12)
  })

  // Flips one check and back: the header moves one between on and off, then returns.
  async function expectToggleMovesCount(section: string, label: string) {
    const [on, off] = headerCount(section)
    await userEvent.click(toggleFor(label))
    const [on2, off2] = headerCount(section)
    expect(Math.abs(on2 - on)).toBe(1)
    expect(on2 + off2).toBe(on + off)
    await userEvent.click(toggleFor(label))
    expect(headerCount(section)).toEqual([on, off])
  }

  it.each([
    ['Email TLD & subdomain', 'Suspicious email TLD'],
    ['Account & signup checks', 'Empty bio'],
    ['Username pattern signals', 'Trailing digits'],
    ['Account & profile signals', 'Decorative Unicode font'],
    ['Activity & timing signals', 'Following fast'],
    ['Post content signals', 'Hashtag spam'],
    ['IP signals', 'Tor exit node'],
  ])('updates the %s on/off split when "%s" is toggled', async (section, label) => {
    renderSection()
    await expandSection(section)
    await expectToggleMovesCount(section, label)
  })

  it('shows a helper hint when the filter is empty', () => {
    renderSection()
    expect(screen.getByText('Click a section to expand and configure its checks.')).toBeInTheDocument()
  })

  it('shows "No checks match" for a query with no hits', async () => {
    renderSection()
    await userEvent.type(screen.getByPlaceholderText('Filter checks…'), 'zzzznotarealcheck')
    expect(await screen.findByText('No checks match "zzzznotarealcheck"')).toBeInTheDocument()
  })

  it('clears the filter via the clear button', async () => {
    renderSection()
    const input = screen.getByPlaceholderText('Filter checks…')
    await userEvent.type(input, 'homoglyph')
    expect(screen.queryByText('Click a section to expand and configure its checks.')).not.toBeInTheDocument()

    await userEvent.click(screen.getByLabelText('Clear filter'))
    expect(input).toHaveValue('')
    expect(screen.getByText('Click a section to expand and configure its checks.')).toBeInTheDocument()
  })

  it('auto-opens a section that matches the filter', async () => {
    renderSection()
    await userEvent.type(screen.getByPlaceholderText('Filter checks…'), 'Tor exit node')
    expect(screen.getAllByText('Tor exit node').length).toBeGreaterThan(0)
  })

  it('auto-opens the account section for the decorative-font check and reveals its band editor', async () => {
    renderSection()
    await userEvent.type(screen.getByPlaceholderText('Filter checks…'), 'decorative')
    // Not treated as "no results", and the auto-opened section renders the band
    // editor (the tier rows' threshold inputs only exist when the section is open).
    expect(screen.queryByText(/No checks match/)).not.toBeInTheDocument()
    expect(screen.getAllByLabelText('Decorative percent threshold').length).toBeGreaterThan(0)
  })
})

describe('ScoringTestsSection — customListsLocked', () => {
  // The custom-list toggle row (e.g. "Default list (N TLDs)" / "Custom TLD
  // list") sits in a "flex items-center gap-3" row, distinct from the
  // "flex items-start" signal-row shape toggleFor() targets.
  function customListToggleFor(labelText: RegExp): HTMLElement {
    const label = screen.getByText(labelText)
    const row = label.closest('.flex.items-center')
    if (!row) throw new Error(`no custom-list toggle row found for "${labelText}"`)
    return within(row as HTMLElement).getAllByRole('button')[0]
  }

  it('does not disable the custom-list toggle when unlocked', async () => {
    render(<Harness customListsLocked={false} />)
    await expandSection('Email TLD & subdomain')
    const toggle = customListToggleFor(/Default list \(\d+ TLDs\)/)
    expect(toggle).not.toBeDisabled()
    expect(screen.queryByText(/Custom lists require a plan upgrade/)).not.toBeInTheDocument()
  })

  it('really disables the custom-list toggle (not just visually) when locked, and shows the lock note', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('Email TLD & subdomain')
    expect(screen.getAllByText(/Custom lists require a plan upgrade/).length).toBeGreaterThan(0)
    const toggle = customListToggleFor(/Default list \(\d+ TLDs\)/)
    // A real HTML disabled attribute (via the wrapping <fieldset disabled>),
    // not just opacity/pointer-events styling — this actually blocks
    // keyboard focus and click/toggle, not just the mouse cursor.
    expect(toggle).toBeDisabled()
  })

  it('does not disable a signal\'s own enable/score toggle when only its custom-list sub-block is locked (e.g. suspicious/common TLD)', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('Email TLD & subdomain')
    expect(toggleFor('Suspicious email TLD')).not.toBeDisabled()
    expect(toggleFor('Uncommon email TLD')).not.toBeDisabled()
    expect(toggleFor('Email domain subdomains')).not.toBeDisabled() // no custom list at all
  })

  it('does not lock unrelated sections (e.g. username pattern signals have no custom lists)', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('Username pattern signals')
    const toggle = toggleFor('High digit ratio')
    expect(toggle).not.toBeDisabled()
  })

  it('locks only the payment/commercial custom domain-list sub-blocks, not their own enable/score toggles', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('Commercial & spam filters')
    expect(toggleFor('Payment/fundraising links in profile fields')).not.toBeDisabled()
    expect(toggleFor('Commercial platform links in profile fields')).not.toBeDisabled()
    const paymentCustomToggle = customListToggleFor(new RegExp(`Default list \\(${DEFAULT_PAYMENT_DOMAINS.length} domains\\)`))
    expect(paymentCustomToggle).toBeDisabled()
  })

  it('locks only the custom-word override for a built-in commercial keyword list, not its enable/score toggle', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('Commercial & spam filters')
    const english = DEFAULT_COMMERCIAL_KEYWORD_LISTS[0]
    expect(toggleFor(`${english.label} commercial keywords`)).not.toBeDisabled()
    const customWordsToggle = customListToggleFor(new RegExp(`Default list \\(${english.words.length} patterns\\)`))
    expect(customWordsToggle).toBeDisabled()
  })

  it('locks adding a new commercial keyword language in full (a caller-added language has no default words)', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('Commercial & spam filters')
    expect(screen.getByRole('button', { name: '+ Add language' })).toBeDisabled()
  })

  it('locks the whole disposable-custom row, toggle included (no default word list to fall back on)', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('Disposable email')
    expect(toggleFor('Custom blocklist')).toBeDisabled()
    expect(screen.getAllByText(/Custom lists require a plan upgrade/).length).toBeGreaterThan(0)
  })

  it('does not lock the other disposable-email signals (community/alternative blocklists, alias, MX-delegation)', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('Disposable email')
    expect(toggleFor('Community blocklist')).not.toBeDisabled()
    expect(toggleFor('Alternative blocklist')).not.toBeDisabled()
  })

  it('locks the whole MX custom providers row (no non-custom baseline to preserve)', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('Disposable email')
    expect(toggleFor('Custom MX provider list')).toBeDisabled()
  })

  it('locks only the notCommonProvider custom allowlist, not its own toggle or the unrelated stopForumSpam toggle', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('Email domain signals')
    // notCommonProvider is enabled by default, so its custom-list sub-block
    // is already visible without needing to click its toggle first.
    const customToggle = customListToggleFor(new RegExp(`Default list \\(${DEFAULT_COMMON_PROVIDERS.length} providers\\)`))
    expect(customToggle).toBeDisabled()
    expect(toggleFor('Not a common provider')).not.toBeDisabled()
    expect(toggleFor('Stop Forum Spam')).not.toBeDisabled()
  })

  it('really disables the IP signals custom keyword/ASN blocklist sub-controls when locked, but not the knownVpsHost toggle itself', async () => {
    render(<Harness customListsLocked={true} />)
    await expandSection('IP signals')
    // knownVpsHost is off by default — enable it to reveal the custom-list sub-block.
    await userEvent.click(toggleFor('Known VPS/hosting provider'))

    expect(screen.getByText(/Custom lists require a plan upgrade/)).toBeInTheDocument()
    const asnBlocklist = screen.getByPlaceholderText(/AS numbers to treat as hosting/) as HTMLTextAreaElement
    expect(asnBlocklist).toBeDisabled()
    // The plain enabled/score toggle above the sub-block is a different
    // entitlement (individual signal weight tuning, not gated here) and
    // must stay interactive.
    expect(toggleFor('Known VPS/hosting provider')).not.toBeDisabled()
  })
})

describe('ScoringTestsSection — decorative font tiers', () => {
  const thresholdInputs = () => screen.getAllByLabelText('Decorative percent threshold') as HTMLInputElement[]

  it('renders the default tiers with distinct percentages', async () => {
    renderSection()
    await expandSection('Account & profile signals')
    const values = thresholdInputs().map(i => i.value)
    expect(values).toHaveLength(4)
    expect(new Set(values).size).toBe(4)
  })

  it('adds a new tier at a percentage that does not collide', async () => {
    renderSection()
    await expandSection('Account & profile signals')
    // The last one: Shared display name's tier list comes first.
    const addButtons = screen.getAllByRole('button', { name: '+ Add tier' })
    await userEvent.click(addButtons[addButtons.length - 1])
    const values = thresholdInputs().map(i => Number(i.value))
    expect(values).toHaveLength(5)
    expect(new Set(values).size).toBe(5) // still all distinct
    expect(screen.queryByText(/another tier uses this %/)).not.toBeInTheDocument()
  })

  it('warns on both rows when two tiers share the same percentage', async () => {
    renderSection()
    await expandSection('Account & profile signals')
    // Collide the second tier (70) with the first (90)
    fireEvent.change(thresholdInputs()[1], { target: { value: '90' } })
    expect(screen.getAllByText(/another tier uses this %/)).toHaveLength(2)
  })
})

describe('ScoringTestsSection — homoglyph toggle', () => {
  it('toggles homoglyph matching on and off', async () => {
    renderSection()
    const toggle = toggleFor('Homoglyph matching')
    expect(toggle).toHaveClass('bg-indigo-500')
    await userEvent.click(toggle)
    expect(toggle).toHaveClass('bg-gray-200')
  })
})

describe('ScoringTestsSection — Email TLD & subdomain', () => {
  it('switches to a custom TLD list and resets back to default', async () => {
    renderSection()
    await expandSection('Email TLD & subdomain')

    const useCustomToggle = screen.getByText(`Default list (${DEFAULT_SUSPICIOUS_TLDS.length} TLDs)`)
      .closest('div')!.querySelector('button')!
    await userEvent.click(useCustomToggle)

    const textarea = screen.getByPlaceholderText(/Space or comma separated TLDs, e\.g: tk ml xyz top/)
    expect(textarea).toHaveValue(DEFAULT_SUSPICIOUS_TLDS.join(' '))

    await userEvent.clear(textarea)
    await userEvent.type(textarea, 'xyz top')
    expect(textarea).toHaveValue('xyz top')

    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }))
    expect(screen.queryByPlaceholderText(/Space or comma separated TLDs/)).not.toBeInTheDocument()
    expect(screen.getByText(`Default list (${DEFAULT_SUSPICIOUS_TLDS.length} TLDs)`)).toBeInTheDocument()
  })

  it('updates the suspicious TLD score', async () => {
    renderSection()
    await expandSection('Email TLD & subdomain')
    const scoreInput = screen.getByText('Suspicious email TLD').closest('.flex.items-start')!.querySelector('input[type="number"]') as HTMLInputElement
    await userEvent.clear(scoreInput)
    await userEvent.type(scoreInput, '55')
    expect(scoreInput).toHaveValue(55)
  })
})

describe('ScoringTestsSection — Account & signup checks', () => {
  it('shows the score input only once a disabled-by-default check is enabled', async () => {
    renderSection()
    await expandSection('Account & signup checks')
    const row = screen.getByText('Zero posts').closest('.flex.items-start')!
    expect(within(row as HTMLElement).queryByRole('spinbutton')).not.toBeInTheDocument()

    await userEvent.click(toggleFor('Zero posts'))
    expect(within(row as HTMLElement).getByRole('spinbutton')).toBeInTheDocument()
  })

  it('shows the max-account-age note and warns when a tier exceeds it', async () => {
    renderSection()
    await expandSection('Account & signup checks')
    await userEvent.click(toggleFor('Unconfirmed email'))

    expect(screen.getByText(/interval tracker only scans accounts up to 7 days old/)).toBeInTheDocument()
    expect(screen.queryByText(/this tier will never fire/)).not.toBeInTheDocument()

    const valueInput = screen.getByLabelText('Period value')
    await userEvent.clear(valueInput)
    await userEvent.type(valueInput, '10')

    expect(await screen.findByText(/this tier will never fire: its period is past the max account age above/)).toBeInTheDocument()
  })

  it("keeps a surviving tier's own unit selection after an earlier tier is removed", async () => {
    renderSection()
    await expandSection('Account & signup checks')
    await userEvent.click(toggleFor('Unconfirmed email'))

    // Default tier: 48 hours -> "2" / "days", at array index 0.
    expect(screen.getByLabelText('Period value')).toHaveValue(2)

    // Add a second tier: default 24 hours -> "1" / "days", at array index 1.
    await userEvent.click(screen.getByRole('button', { name: '+ Add tier' }))
    expect(screen.getAllByLabelText('Period unit')).toHaveLength(2)

    // Sorted ascending by hours, the new 24h tier renders first. Switch its
    // unit to "hours" so its local state (24/hours) is distinct from the
    // other tier's (2/days): if the two rows' local state ever got mixed
    // up on removal, this makes it obvious.
    await userEvent.selectOptions(screen.getAllByLabelText('Period unit')[0], 'hours')
    expect(screen.getAllByLabelText('Period value')[0]).toHaveValue(24)
    expect(screen.getAllByLabelText('Period value')[1]).toHaveValue(2)

    // Remove the second displayed row: the original 48h tier, added first
    // (array index 0), before the second tier (array index 1). Removing an
    // earlier array index than a later one is exactly what shifts the
    // surviving row's index.
    await userEvent.click(screen.getAllByRole('button', { name: '✕' })[1])

    // Only the 24h/"hours" tier should remain, showing its own state, not
    // "2"/"days" inherited from the removed row's stale component instance.
    expect(screen.getAllByLabelText('Period value')).toHaveLength(1)
    expect(screen.getByLabelText('Period value')).toHaveValue(24)
    expect(screen.getByLabelText('Period unit')).toHaveValue('hours')
  })
})

describe('ScoringTestsSection — Commercial & spam filters', () => {
  it('switches to a custom payment domain list and resets back to default', async () => {
    renderSection()
    await expandSection('Commercial & spam filters')

    const useCustomToggle = screen.getByText(`Default list (${DEFAULT_PAYMENT_DOMAINS.length} domains)`)
      .closest('div')!.querySelector('button')!
    await userEvent.click(useCustomToggle)
    expect(screen.getByPlaceholderText(/paypal\.com ko-fi\.com/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }))
    expect(screen.queryByPlaceholderText(/paypal\.com ko-fi\.com/)).not.toBeInTheDocument()
  })

  it('renders the default commercial keyword lists', async () => {
    renderSection()
    await expandSection('Commercial & spam filters')
    expect(screen.getByText(`${DEFAULT_COMMERCIAL_KEYWORD_LISTS[0].label} commercial keywords`)).toBeInTheDocument()
  })
})

describe('ScoringTestsSection — Custom keyword groups', () => {
  it('shows an empty-state message when there are no groups', async () => {
    renderSection()
    await expandSection('Custom keyword groups')
    expect(screen.getByText(/No groups yet\./)).toBeInTheDocument()
  })
})

describe('ScoringTestsSection — Disposable email', () => {
  it('warns when mxDisposable is enabled but no disposable lists are', async () => {
    renderSection()
    await expandSection('Disposable email')
    expect(screen.queryByText(/No disposable lists are enabled/)).not.toBeInTheDocument()

    await userEvent.click(toggleFor('Community blocklist'))
    expect(await screen.findByText(/No disposable lists are enabled/)).toBeInTheDocument()
  })

  it('shows a custom domain textarea when the custom blocklist is enabled', async () => {
    renderSection()
    await expandSection('Disposable email')
    await userEvent.click(toggleFor('Custom blocklist'))
    expect(screen.getByPlaceholderText(/mailnull\.com trashmail\.com/)).toBeInTheDocument()
  })

  it('opens and closes the alias providers modal', async () => {
    renderSection()
    await expandSection('Disposable email')
    await userEvent.click(screen.getByText('Which services are covered?'))
    expect(screen.getByText('Covered alias services')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByText('Covered alias services')).not.toBeInTheDocument()
  })

  it('closes the alias providers modal on Escape', async () => {
    renderSection()
    await expandSection('Disposable email')
    await userEvent.click(screen.getByText('Which services are covered?'))
    expect(screen.getByText('Covered alias services')).toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByText('Covered alias services')).not.toBeInTheDocument()
  })
})

describe('ScoringTestsSection — Email domain signals', () => {
  it('offers hashed lookups by default once Stop Forum Spam is turned on, and explains why', async () => {
    renderSection()
    await expandSection('Email domain signals')
    expect(screen.queryByText(/Send a hash, not the email address/)).not.toBeInTheDocument()
    await userEvent.click(toggleFor('Stop Forum Spam'))
    expect(screen.getByText(/address itself never leaves Fediponics/)).toBeInTheDocument()
    expect(screen.getByText(/Mention them in your\s+privacy notice/)).toBeInTheDocument()
    // Hashed lookups skip Stop Forum Spam's blacklists, so that option is hidden.
    expect(screen.queryByText(/auto-blacklist/)).not.toBeInTheDocument()
  })

  it('shows the auto-blacklist sub-option and a warning once hashing is turned off', async () => {
    renderSection()
    await expandSection('Email domain signals')
    await userEvent.click(toggleFor('Stop Forum Spam'))
    await userEvent.click(screen.getByRole('button', { name: 'Send a hash, not the email address' }))
    expect(screen.getByText(/full email address is sent to Stop Forum Spam/)).toBeInTheDocument()
    expect(screen.getByText(/auto-blacklist/)).toBeInTheDocument()
  })

  it('switches to a custom common-provider list', async () => {
    renderSection()
    await expandSection('Email domain signals')
    const useCustomToggle = screen.getByText(/Default list \(\d+ providers\)/).closest('div')!.querySelector('button')!
    await userEvent.click(useCustomToggle)
    expect(screen.getByPlaceholderText(/gmail\.com yahoo\.com posteo\.de/)).toBeInTheDocument()
  })

  it('shows the common-provider list while either check that uses it is on', async () => {
    renderSection()
    await expandSection('Email domain signals')
    const list = () => screen.queryByText(/Default list \(\d+ providers\)/)
    expect(screen.getByText('Common email providers')).toBeInTheDocument()
    await userEvent.click(toggleFor('Not a common provider'))
    expect(list()).toBeInTheDocument()
    await userEvent.click(toggleFor('Uncommon email domain shared with other new accounts'))
    expect(list()).not.toBeInTheDocument()
  })
})

describe('ScoringTestsSection — IP signals', () => {
  it('renders IP signal rows', async () => {
    renderSection()
    await expandSection('IP signals')
    expect(screen.getByText('Tor exit node')).toBeInTheDocument()
    expect(screen.getByText('IP shared with other new accounts')).toBeInTheDocument()
    expect(screen.getByText('IP subnet shared with other new accounts')).toBeInTheDocument()
  })
})
