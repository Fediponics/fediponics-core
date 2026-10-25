import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

const stopScanner = vi.fn()
vi.mock('./scanner.js', () => ({ stopScanner: (...args: unknown[]) => stopScanner(...args) }))

async function loadDeleter() {
  vi.resetModules()
  const db = (await import('./db/index.js')).default
  const { createInstanceDeleter } = await import('./instance-deletion.js')
  return { db, ...createInstanceDeleter({}) }
}

describe('deleteInstanceData', () => {
  beforeEach(() => stopScanner.mockClear())

  // A live interval timer would otherwise keep firing for the deleted instance.
  it('stops the instance scanner once its data is deleted', async () => {
    const { db, deleteInstanceData } = await loadDeleter()
    const id = globalThis.crypto.randomUUID()
    db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(id, 'https://gone.example', 'cid', 'csec')

    deleteInstanceData(id, 'https://gone.example')

    expect(db.prepare('SELECT 1 FROM instances WHERE id = ?').get(id)).toBeUndefined()
    expect(stopScanner).toHaveBeenCalledWith(id)
  })

  it('leaves the scanner running when the deletion fails', async () => {
    const { db } = await loadDeleter()
    const id = globalThis.crypto.randomUUID()
    db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(id, 'https://busy.example', 'cid', 'csec')
    const { createInstanceDeleter } = await import('./instance-deletion.js')
    const { deleteInstanceData } = createInstanceDeleter({ onDeleteInstance: () => { throw new Error('boom') } })

    expect(() => deleteInstanceData(id, 'https://busy.example')).toThrow('boom')
    expect(stopScanner).not.toHaveBeenCalled()
    expect(db.prepare('SELECT 1 FROM instances WHERE id = ?').get(id)).toBeDefined()
  })
})
