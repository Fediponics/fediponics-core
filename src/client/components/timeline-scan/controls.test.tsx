// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { StatusPill } from './controls.tsx'
import type { Config } from './types.ts'

function config(overrides: Partial<Config>): Config {
  return {
    enabled: true, ephemeral_token_mode: false, storage_notice: false, stream_status: null, stream_error: null,
    stream_updated_at: null, posts_seen: 0, posts_seen_since: null, scope: 'all',
    report_limit: 20, report_limit_until: null, report_limit_by: null,
    ...overrides,
  }
}

describe('StatusPill', () => {
  it.each([
    [{ enabled: false, stream_status: 'connected' }, 'Stopped'],
    [{ stream_status: 'connected' }, 'Running'],
    [{ stream_status: 'error' }, 'Stream error'],
    [{ stream_status: 'connecting' }, 'Reconnecting'],
    [{ stream_status: 'reconnecting' }, 'Reconnecting'],
    [{ stream_status: null }, 'Starting'],
    [{ stream_status: 'something new' }, 'Starting'],
  ] as [Partial<Config>, string][])('%o shows %s', (overrides, label) => {
    render(<StatusPill config={config(overrides)} />)
    expect(screen.getByText(label)).toBeTruthy()
  })
})
