// Allowlist of Mastodon API mutations this app is permitted to make.
// Any POST or DELETE not matching these patterns will throw at the HTTP layer
// before a network request is ever sent.

const ALLOWED_POST_PATHS: RegExp[] = [
  /^\/api\/v1\/statuses$/,
  /^\/api\/v2\/media$/,
  /^\/api\/v1\/admin\/accounts\/[^/]+\/action$/,
  /^\/api\/v1\/admin\/accounts\/[^/]+\/approve$/,
  /^\/api\/v1\/admin\/accounts\/[^/]+\/reject$/,
  /^\/api\/v1\/admin\/accounts\/[^/]+\/unsuspend$/,
  /^\/api\/v1\/admin\/accounts\/[^/]+\/unsilence$/,
  /^\/api\/v1\/admin\/reports\/[^/]+\/resolve$/,
  /^\/api\/v1\/admin\/reports\/[^/]+\/reopen$/,
  /^\/api\/v1\/admin\/domain_blocks$/,
  /^\/api\/v1\/admin\/domain_allows$/,
  /^\/api\/v1\/admin\/email_domain_blocks$/,
  /^\/api\/v1\/admin\/ip_blocks$/,
  /^\/api\/v1\/admin\/measures$/,
]

const ALLOWED_DELETE_PATHS: RegExp[] = [
  /^\/api\/v1\/admin\/domain_blocks\/[^/]+$/,
  /^\/api\/v1\/admin\/domain_allows\/[^/]+$/,
  /^\/api\/v1\/admin\/email_domain_blocks\/[^/]+$/,
  /^\/api\/v1\/admin\/ip_blocks\/[^/]+$/,
  /^\/api\/v1\/statuses\/[^/]+$/,
]

const ALLOWED_PUT_PATHS: RegExp[] = [
  /^\/api\/v1\/admin\/reports\/[^/]+$/,
  // Upgrading an existing domain block's severity (IFTAS's manual "Approve &
  // Block" on an already-blocked-at-a-lower-severity conflict): Mastodon's
  // create endpoint 422s on a domain that already has a block regardless of
  // the requested severity, so escalating it means PUT-ing the existing
  // block's own id — see tryRecoverDuplicateBlock in iftas-sync.ts.
  /^\/api\/v1\/admin\/domain_blocks\/[^/]+$/,
]

// `delete` permanently destroys an account — this app never does that.
const ALLOWED_ACCOUNT_ACTION_TYPES = new Set(['none', 'disable', 'silence', 'sensitive', 'suspend'])

const ACTION_PATH_RE = /^\/api\/v1\/admin\/accounts\/[^/]+\/action$/

const ALLOWED_REPORT_CATEGORIES = new Set(['spam', 'violation', 'other'])
const ALLOWED_REPORT_PUT_FIELDS = new Set(['category', 'rule_ids'])
const REPORT_PUT_PATH_RE = /^\/api\/v1\/admin\/reports\/[^/]+$/

export class ForbiddenMastodonActionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ForbiddenMastodonActionError'
  }
}

export function assertAllowedMastodonMutation(method: string, path: string, body?: unknown): void {
  const m = method.toUpperCase()

  if (m === 'POST') {
    if (!ALLOWED_POST_PATHS.some((re) => re.test(path))) {
      throw new ForbiddenMastodonActionError(`Blocked POST to Mastodon: ${path}`)
    }
    if (ACTION_PATH_RE.test(path)) {
      const type = (body as Record<string, unknown> | undefined)?.type
      if (!ALLOWED_ACCOUNT_ACTION_TYPES.has(String(type))) {
        throw new ForbiddenMastodonActionError(`Blocked account action type: "${type}"`)
      }
    }
    return
  }

  if (m === 'DELETE') {
    if (!ALLOWED_DELETE_PATHS.some((re) => re.test(path))) {
      throw new ForbiddenMastodonActionError(`Blocked DELETE to Mastodon: ${path}`)
    }
    return
  }

  if (m === 'PUT') {
    if (!ALLOWED_PUT_PATHS.some((re) => re.test(path))) {
      throw new ForbiddenMastodonActionError(`Blocked PUT to Mastodon: ${path}`)
    }
    if (REPORT_PUT_PATH_RE.test(path)) {
      const obj = (body ?? {}) as Record<string, unknown>
      for (const key of Object.keys(obj)) {
        if (!ALLOWED_REPORT_PUT_FIELDS.has(key)) {
          throw new ForbiddenMastodonActionError(`Blocked report PUT field: "${key}"`)
        }
      }
      if ('category' in obj && !ALLOWED_REPORT_CATEGORIES.has(String(obj.category))) {
        throw new ForbiddenMastodonActionError(`Blocked report category: "${obj.category}"`)
      }
    }
    return
  }

  if (m !== 'GET') {
    throw new ForbiddenMastodonActionError(`Blocked unexpected method: ${m}`)
  }
}
