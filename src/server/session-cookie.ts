import type { Request, Response } from 'express'
import { SESSION_MAX_AGE_SECONDS } from './db/index.js'

// req.secure reflects the actual connection (honors X-Forwarded-Proto when
// trust proxy is on) — checked in addition to NODE_ENV so a deployment
// reachable over HTTPS still gets a Secure cookie even if NODE_ENV was left
// unset/misconfigured, without breaking plain-HTTP local dev.
export function setSessionCookie(req: Request, res: Response, sessionId: string): void {
  const secure = (req.secure || process.env.NODE_ENV === 'production') ? '; Secure' : ''
  res.setHeader(
    'Set-Cookie',
    `session=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`
  )
}
