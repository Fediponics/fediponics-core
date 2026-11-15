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

  // They hold scan data about the instance's accounts.
  it("forgets the instance's dry-run scores, and only its own", async () => {
    const { db, deleteInstanceData } = await loadDeleter()
    const { rememberDryRun, getDryRunScore } = await import('./dry-run-scores.js')
    const id = globalThis.crypto.randomUUID()
    db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(id, 'https://gone.example', 'cid', 'csec')
    const entry = { account_id: 'a1', score: 1, reasons: [] } as unknown as import('./scanner-types.js').DryRunEntry
    const ref = rememberDryRun(id, [entry])
    const otherRef = rememberDryRun('other-instance', [entry])

    deleteInstanceData(id, 'https://gone.example')

    expect(getDryRunScore(id, ref, 'a1')).toBeNull()
    expect(getDryRunScore('other-instance', otherRef, 'a1')).not.toBeNull()
  })
})
