// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { ScannerActionRow } from './ScannerActionRow.tsx'
import { EMPTY_DRY_RUN_FILTER } from './dryRunFilter.ts'

const noop = () => {}
function renderRow(overrides: Partial<ComponentProps<typeof ScannerActionRow>>) {
  return render(<ScannerActionRow
    scopeErrorBanner={null} instanceHost="mastodon.example" config={null}
    saving={false} isDirty={false} extraSaveFailed={false} onSave={noop}
    running={false} runNowError={null} setRunNowError={noop} onRunNow={noop}
    dryRunUseUnsaved={false} unsavedTimezone={null} setDryRunUseUnsaved={noop} dryRunning={false} onRunDryRun={noop}
    dryRunError={null} setDryRunError={noop} dryRunFilter={EMPTY_DRY_RUN_FILTER} setDryRunFilter={noop}
    handlesInput="" setHandlesInput={noop} handlesRunning={false} onRunHandlesDryRun={noop}
    rateLimits={null}
    {...overrides}
  />)
}

describe('ScannerActionRow — save status', () => {
  it('says the changes are not saved while they still are not', () => {
    renderRow({ saveUnreachable: true, isDirty: true, extraSaveFailed: true })
    expect(screen.getByText(/Couldn't reach the server/)).toBeInTheDocument()
    // One explanation, not two.
    expect(screen.queryByText(/Some settings failed to save/)).not.toBeInTheDocument()
  })

  it('drops that once nothing is left to save, since the save may have landed', () => {
    renderRow({ saveUnreachable: true, isDirty: false })
    expect(screen.queryByText(/Couldn't reach the server/)).not.toBeInTheDocument()
    expect(screen.getByText('Nothing to save - no changes made')).toBeInTheDocument()
  })
})
