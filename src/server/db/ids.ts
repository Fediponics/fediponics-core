import { randomUUID } from 'node:crypto'

// Primary-key generator for the entity tables (app_users, instances, tokens,
// organizations). They use random UUIDv4s rather than sequential integers so ids
// are not enumerable when they surface in URLs/API responses. Matches the format
// already used for sessions.id.
export function newId(): string {
  return randomUUID()
}
