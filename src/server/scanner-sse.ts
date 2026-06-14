import { Response } from 'express'

const clients = new Map<number, Set<Response>>()

export function registerSseClient(instanceId: number, res: Response): () => void {
  if (!clients.has(instanceId)) clients.set(instanceId, new Set())
  const set = clients.get(instanceId)!
  set.add(res)
  return () => {
    set.delete(res)
    if (set.size === 0) clients.delete(instanceId)
  }
}

export function broadcastConfig(instanceId: number, payload: object): void {
  const set = clients.get(instanceId)
  if (!set?.size) return
  const line = `data: ${JSON.stringify(payload)}\n\n`
  for (const res of set) {
    try { res.write(line) } catch { /* client already disconnected */ }
  }
}
