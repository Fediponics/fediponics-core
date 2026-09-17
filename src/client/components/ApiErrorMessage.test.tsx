// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'
import { MASTODON_403 } from '../lib/api.ts'

describe('ApiErrorMessage', () => {
  it('renders the 403 explanation for a mastodon_403 error', () => {
    render(<ApiErrorMessage error={MASTODON_403} />)
    expect(screen.getByText('Access denied (403)')).toBeInTheDocument()
    // "Admin" is in a <strong> tag so the text is split — match via the paragraph's full text
    expect(screen.getByText(/Managing this feature requires/)).toBeInTheDocument()
  })

  it('renders a generic error message for any other error string', () => {
    render(<ApiErrorMessage error="Something went wrong" />)
    expect(screen.getByText('Something went wrong')).toBeInTheDocument()
    expect(screen.queryByText('Access denied (403)')).not.toBeInTheDocument()
  })
})
