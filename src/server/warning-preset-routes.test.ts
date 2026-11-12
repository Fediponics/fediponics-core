import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

async function loadApp() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  return { app: buildTestApp(), seedSession }
}

describe('/api/warning-presets', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  let cookie: string
  beforeEach(async () => {
    env = await loadApp()
    cookie = (await env.seedSession()).cookie
  })

  const send = (method: 'post' | 'put' | 'delete', path: string, body?: unknown, c = cookie) =>
    request(env.app)[method](`/api/warning-presets${path}`).set('Cookie', c).set('x-requested-with', 'test').send(body as object)
  const list = (c = cookie) => request(env.app).get('/api/warning-presets').set('Cookie', c)

  it('requires a session', async () => {
    const res = await request(env.app).get('/api/warning-presets')
    expect(res.status).toBe(401)
  })

  it('creates, lists alphabetically, updates and deletes presets', async () => {
    const b = await send('post', '', { title: 'Spam', text: '  Your account posted spam.  ' })
    expect(b.status).toBe(200)
    expect(b.body.preset).toMatchObject({ title: 'Spam', text: 'Your account posted spam.' })
    await send('post', '', { title: 'Abuse', text: 'Harassment is not allowed.' })

    expect((await list()).body.presets.map((p: { title: string }) => p.title)).toEqual(['Abuse', 'Spam'])

    const id = b.body.preset.id
    const updated = await send('put', `/${id}`, { title: 'Spam v2', text: 'Edited.' })
    expect(updated.status).toBe(200)
    expect(updated.body.preset).toMatchObject({ id, title: 'Spam v2', text: 'Edited.' })

    expect((await send('delete', `/${id}`)).status).toBe(200)
    expect((await list()).body.presets).toHaveLength(1)
    expect((await send('delete', `/${id}`)).status).toBe(404)
  })

  it('rejects empty or oversized text and oversized titles', async () => {
    expect((await send('post', '', { title: 'x', text: '   ' })).status).toBe(400)
    expect((await send('post', '', { text: 'a'.repeat(5001) })).status).toBe(400)
    expect((await send('post', '', { title: 't'.repeat(256), text: 'ok' })).status).toBe(400)
    expect((await send('post', '', { text: 'untitled is fine' })).status).toBe(200)
  })

  it('treats a null title as empty and measures length after trimming', async () => {
    const res = await send('post', '', { title: null, text: `\n\n${'a'.repeat(5000)}\n\n` })
    expect(res.status).toBe(200)
    expect(res.body.preset).toMatchObject({ title: '' })
    expect(res.body.preset.text).toHaveLength(5000)
    expect((await send('post', '', { title: 5, text: 'x' })).body.error).toMatch(/title must be a string/)
  })

  it('keeps presets per instance', async () => {
    const id = (await send('post', '', { title: 'Mine', text: 'Only mine.' })).body.preset.id
    const other = (await env.seedSession({ instanceUrl: 'https://other.social' })).cookie
    expect((await list(other)).body.presets).toEqual([])
    expect((await send('put', `/${id}`, { title: 'Theirs', text: 'Hijacked' }, other)).status).toBe(404)
    expect((await send('delete', `/${id}`, undefined, other)).status).toBe(404)
  })

  it('imports presets and skips ones already stored', async () => {
    await send('post', '', { title: 'Spam', text: 'Spam text' })
    const res = await send('post', '/import', { presets: [
      { title: 'Spam', text: 'Spam text' },
      { title: 'Abuse', text: 'Abuse text' },
      { title: 'Abuse', text: 'Abuse text' },
      { title: '', text: 'No title' },
    ] })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ added: 2, skipped: 2 })
    expect((await list()).body.presets).toHaveLength(3)
  })

  it('rejects an import with an invalid preset, naming it, and stores nothing', async () => {
    const res = await send('post', '/import', { presets: [{ title: 'ok', text: 'fine' }, { title: 'bad' }] })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/Preset 2/)
    expect((await list()).body.presets).toEqual([])
  })

  it('counts duplicate rows against the limit on import', async () => {
    const { instanceId, cookie: c } = await env.seedSession({ instanceUrl: 'https://full.social' })
    const rawDb = (await import('./db/index.js')).default
    const insert = rawDb.prepare('INSERT INTO account_warning_presets (instance_id, title, text) VALUES (?, ?, ?)')
    for (let i = 0; i < 199; i++) insert.run(instanceId, `t${i}`, `text ${i}`)
    insert.run(instanceId, 't0', 'text 0')

    const res = await send('post', '/import', { presets: [{ title: 'new', text: 'new' }] }, c)
    expect(res.status).toBe(400)
    expect((await list(c)).body.presets).toHaveLength(200)
  })

  it('rejects a non-array import', async () => {
    expect((await send('post', '/import', { presets: { title: 'x', text: 'y' } })).status).toBe(400)
  })
})
