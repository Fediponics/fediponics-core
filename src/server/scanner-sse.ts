import { Response } from 'express'

// Each connected tab keeps its own session's token id, for fields that
// are only meaningful per-recipient (see broadcastConfig's enrichForClient).
interface SseClient { res: Response; tokenId: string }

const clients = new Map<string, Set<SseClient>>()

export function registerSseClient(instanceId: string, res: Response, tokenId: string): () => void {
  if (!clients.has(instanceId)) clients.set(instanceId, new Set())
  const set = clients.get(instanceId)!
  const client: SseClient = { res, tokenId }
  set.add(client)
  return () => {
    set.delete(client)
    if (set.size === 0) clients.delete(instanceId)
  }
}

export const SSE_HEARTBEAT_MS = 25_000

// Keepalive that also ends the stream once its session is gone; returns a stop function.
export function startSseHeartbeat(res: Response, stillAllowed: () => Promise<boolean>, intervalMs = SSE_HEARTBEAT_MS): () => void {
  // eslint-disable-next-line @typescript-eslint/no-misused-promises -- the body catches its own errors
  const timer = setInterval(async () => {
    try {
      if (!(await stillAllowed())) {
        clearInterval(timer)
        res.end()
        return
      }
      res.write(': keepalive\n\n')
    } catch { /* client already disconnected */ }
  }, intervalMs)
  return () => clearInterval(timer)
}

// Broadcasts `payload` to every client for instanceId. `enrichForClient`,
// if given, runs once per client with that client's own token id, merging
// the result onto `payload` — for fields that depend on which token the
// recipient holds, not on whoever triggered the broadcast.
export function broadcastConfig(instanceId: string, payload: object, enrichForClient?: (tokenId: string) => Record<string, unknown>): void {
  const set = clients.get(instanceId)
  if (!set?.size) return
  for (const client of set) {
    let body: object = payload
    if (enrichForClient) {
      try { body = { ...payload, ...enrichForClient(client.tokenId) } }
      catch { /* enrichment failed for this client; still send the base payload */ }
    }
    const line = `data: ${JSON.stringify(body)}\n\n`
    try { client.res.write(line) } catch { /* client already disconnected */ }
  }
}

export function broadcastAll(payload: object): void {
  const line = `data: ${JSON.stringify(payload)}\n\n`
  for (const set of clients.values()) {
    for (const client of set) {
      try { client.res.write(line) } catch { /* client already disconnected */ }
    }
  }
}
