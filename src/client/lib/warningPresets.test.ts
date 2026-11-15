import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiSend = vi.hoisted(() => vi.fn())
const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('./api.ts', () => ({ apiSend, apiFetch }))

import {
  importWarningPresets, loadWarningPresets, invalidateWarningPresets, onWarningPresetsChanged, validateImport,
} from './warningPresets.ts'

const okJson = (body: unknown) => ({ ok: true, json: async () => body }) as unknown as Response

beforeEach(() => {
  apiSend.mockReset()
  apiFetch.mockReset()
  invalidateWarningPresets()
})

describe('validateImport', () => {
  it('accepts null titles and trims values', () => {
    expect(validateImport([{ title: null, text: '  hi  ' }])).toEqual({ presets: [{ title: '', text: 'hi' }] })
  })

  it('names the first bad preset', () => {
    expect(validateImport([{ text: 'ok' }, { title: 'x' }])).toEqual({ error: 'Preset 2: warning text is missing.' })
  })

  it('rejects a non-list', () => {
    expect(validateImport({ text: 'x' })).toHaveProperty('error')
  })
})

describe('importWarningPresets', () => {
  it('splits large imports into batches under the body limit and sums the results', async () => {
    apiSend.mockImplementation(async (_url, init) => okJson({ added: init.json.presets.length, skipped: 0 }))
    const presets = Array.from({ length: 30 }, (_, i) => ({ title: `t${i}`, text: 'x'.repeat(4000) }))

    expect(await importWarningPresets(presets)).toEqual({ added: 30, skipped: 0 })
    expect(apiSend.mock.calls.length).toBeGreaterThan(1)
    for (const [, init] of apiSend.mock.calls) {
      expect(new TextEncoder().encode(JSON.stringify(init.json)).length).toBeLessThan(50_000)
    }
    const sent = apiSend.mock.calls.flatMap(([, init]) => init.json.presets)
    expect(sent).toEqual(presets)
  })

  it('reports what was imported before a failing batch', async () => {
    apiSend
      .mockImplementationOnce(async () => okJson({ added: 10, skipped: 0 }))
      .mockRejectedValueOnce(new Error('boom'))
    const presets = Array.from({ length: 30 }, (_, i) => ({ title: `t${i}`, text: 'x'.repeat(4000) }))
    expect(await importWarningPresets(presets)).toEqual({ added: 10, skipped: 0, error: 'boom' })
  })
})

describe('loadWarningPresets', () => {
  it('fetches once per host until invalidated', async () => {
    apiFetch.mockImplementation(async () => okJson({ presets: [{ id: 1, title: 'a', text: 'b' }] }))
    await loadWarningPresets('a.example')
    await loadWarningPresets('a.example')
    expect(apiFetch).toHaveBeenCalledTimes(1)
    await loadWarningPresets('b.example')
    expect(apiFetch).toHaveBeenCalledTimes(2)
    invalidateWarningPresets()
    await loadWarningPresets('a.example')
    expect(apiFetch).toHaveBeenCalledTimes(3)
  })

  it('tells subscribers when presets change', () => {
    const fn = vi.fn()
    const unsubscribe = onWarningPresetsChanged(fn)
    invalidateWarningPresets()
    expect(fn).toHaveBeenCalledOnce()
    unsubscribe()
    invalidateWarningPresets()
    expect(fn).toHaveBeenCalledOnce()
  })

  it('drops the cache and tells subscribers when another tab changes presets', async () => {
    apiFetch.mockImplementation(async () => okJson({ presets: [] }))
    await loadWarningPresets('a.example')
    const fn = vi.fn()
    const unsubscribe = onWarningPresetsChanged(fn)
    const otherTab = new BroadcastChannel('fediponics-warning-presets')
    otherTab.postMessage('changed')
    await vi.waitFor(() => expect(fn).toHaveBeenCalledOnce())
    otherTab.close()
    unsubscribe()
    await loadWarningPresets('a.example')
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('does not cache a failed load', async () => {
    apiFetch.mockRejectedValueOnce(new Error('offline'))
    expect(await loadWarningPresets('a.example')).toEqual([])
    apiFetch.mockImplementation(async () => okJson({ presets: [] }))
    await loadWarningPresets('a.example')
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })
})
