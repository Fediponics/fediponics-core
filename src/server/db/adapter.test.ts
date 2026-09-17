import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getClient() {
  vi.resetModules()
  const mod = await import('./client.js')
  mod.default.exec('CREATE TABLE widgets (id INTEGER PRIMARY KEY, name TEXT NOT NULL, qty INTEGER NOT NULL DEFAULT 0)')
  return mod
}

describe('SqliteAdapter (dbClient)', () => {
  let dbClient: Awaited<ReturnType<typeof getClient>>['dbClient']

  beforeEach(async () => {
    dbClient = (await getClient()).dbClient
  })

  it('run inserts a row and reports changes/lastInsertRowid', async () => {
    const result = await dbClient.run('INSERT INTO widgets (name, qty) VALUES (?, ?)', ['sprocket', 3])
    expect(result.changes).toBe(1)
    expect(result.lastInsertRowid).toBe(1)
  })

  it('get returns undefined when no row matches, and the row otherwise', async () => {
    expect(await dbClient.get('SELECT * FROM widgets WHERE name = ?', ['missing'])).toBeUndefined()
    await dbClient.run('INSERT INTO widgets (name, qty) VALUES (?, ?)', ['sprocket', 3])
    const row = await dbClient.get<{ name: string; qty: number }>('SELECT * FROM widgets WHERE name = ?', ['sprocket'])
    expect(row?.qty).toBe(3)
  })

  it('all returns every matching row', async () => {
    await dbClient.run('INSERT INTO widgets (name, qty) VALUES (?, ?)', ['a', 1])
    await dbClient.run('INSERT INTO widgets (name, qty) VALUES (?, ?)', ['b', 2])
    const rows = await dbClient.all<{ name: string }>('SELECT * FROM widgets ORDER BY name')
    expect(rows.map((r) => r.name)).toEqual(['a', 'b'])
  })

  it('supports named parameters via an object', async () => {
    await dbClient.run('INSERT INTO widgets (name, qty) VALUES (@name, @qty)', { name: 'gizmo', qty: 5 })
    const row = await dbClient.get<{ qty: number }>('SELECT qty FROM widgets WHERE name = @name', { name: 'gizmo' })
    expect(row?.qty).toBe(5)
  })

  it('exec runs DDL/multi-statement SQL directly', async () => {
    await dbClient.exec("INSERT INTO widgets (name, qty) VALUES ('x', 1); INSERT INTO widgets (name, qty) VALUES ('y', 2);")
    const rows = await dbClient.all('SELECT * FROM widgets')
    expect(rows).toHaveLength(2)
  })

  describe('transaction', () => {
    it('commits every write when the callback returns normally', async () => {
      const result = await dbClient.transaction((tx) => {
        tx.run('INSERT INTO widgets (name, qty) VALUES (?, ?)', ['a', 1])
        tx.run('INSERT INTO widgets (name, qty) VALUES (?, ?)', ['b', 2])
        return tx.get<{ c: number }>('SELECT COUNT(*) as c FROM widgets')?.c
      })
      expect(result).toBe(2)
      expect(await dbClient.all('SELECT * FROM widgets')).toHaveLength(2)
    })

    it('rolls back every write when the callback throws', async () => {
      await expect(
        dbClient.transaction((tx) => {
          tx.run('INSERT INTO widgets (name, qty) VALUES (?, ?)', ['a', 1])
          throw new Error('boom')
        })
      ).rejects.toThrow('boom')
      expect(await dbClient.all('SELECT * FROM widgets')).toHaveLength(0)
    })

    it('honors the immediate mode option', async () => {
      const result = await dbClient.transaction((tx) => {
        return tx.run('INSERT INTO widgets (name, qty) VALUES (?, ?)', ['a', 1]).changes
      }, 'immediate')
      expect(result).toBe(1)
    })
  })
})
