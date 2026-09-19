// Mock Mastodon server for Playwright e2e tests.
// Implements the subset of the Mastodon API that Fediponics calls during auth
// and basic admin operations. Auto-approves OAuth flows so tests can drive the
// full login sequence without a real Mastodon instance.
//
// Start via playwright.config.ts webServer; configure responses via the
// /mock-control endpoints before navigating the browser through auth.

import http from 'node:http'
import express, { Request, Response } from 'express'

const app = express()
app.use(express.json())
app.use(express.urlencoded({ extended: false }))

// --- Configurable state ---

type AccountConfig = {
  username: string
  display_name: string
  role: { name: string; permissions: string }
}

let accountConfig: AccountConfig = {
  username: 'testadmin',
  display_name: 'Test Admin',
  role: { name: 'Admin', permissions: '255' },
}

// POST /mock-control/account — override what verify_credentials returns.
// Call before navigating through the login flow to set up the expected user.
app.post('/mock-control/account', (req: Request, res: Response) => {
  accountConfig = { ...accountConfig, ...(req.body as Partial<AccountConfig>) }
  res.json({ ok: true })
})

// POST /mock-control/reset — restore defaults between tests.
app.post('/mock-control/reset', (_req: Request, res: Response) => {
  accountConfig = {
    username: 'testadmin',
    display_name: 'Test Admin',
    role: { name: 'Admin', permissions: '255' },
  }
  mockAccounts = defaultMockAccounts()
  mockDomainBlocks = []
  mockDomainAllows = []
  for (const key of Object.keys(mockIftasCsv)) delete mockIftasCsv[key]
  res.json({ ok: true })
})

// --- OAuth / app registration ---

// POST /api/v1/apps
app.post('/api/v1/apps', (_req: Request, res: Response) => {
  res.json({ client_id: 'mock-client-id', client_secret: 'mock-client-secret' })
})

// GET /oauth/authorize — auto-approve; redirect back with code immediately.
// The app registers with redirect_uri=http://localhost:3000/auth/callback, so
// the mock sends the browser straight there without any consent UI.
app.get('/oauth/authorize', (req: Request, res: Response) => {
  const { redirect_uri, state } = req.query as Record<string, string>
  if (!redirect_uri) { res.status(400).send('Missing redirect_uri'); return }
  const dest = new URL(redirect_uri)
  dest.searchParams.set('code', 'mock-auth-code')
  if (state) dest.searchParams.set('state', state)
  res.redirect(dest.toString())
})

// POST /oauth/token — accept any code, return a bearer token with full scope.
// Tests need admin:write to save scanner config (silence/freeze auto-actions).
app.post('/oauth/token', (_req: Request, res: Response) => {
  res.json({ access_token: 'mock-access-token', token_type: 'Bearer', scope: 'read write:statuses admin:read admin:write' })
})

// POST /oauth/revoke
app.post('/oauth/revoke', (_req: Request, res: Response) => {
  res.json({})
})

// --- Account / instance ---

// GET /api/v1/accounts/verify_credentials
app.get('/api/v1/accounts/verify_credentials', (_req: Request, res: Response) => {
  res.json(accountConfig)
})

// GET /api/v1/instance — used by the scanner for language detection
app.get('/api/v1/instance', (_req: Request, res: Response) => {
  res.json({ languages: ['en'] })
})

// GET /api/v2/instance
app.get('/api/v2/instance', (_req: Request, res: Response) => {
  res.json({ usage: { users: { active_month: 42 } } })
})

// --- Admin accounts ---

const PORT = parseInt(process.env.MOCK_MASTODON_PORT ?? '4777', 10)
const MOCK_BASE = `http://localhost:${PORT}`

function recentDate(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString()
}

function defaultMockAccounts() {
  return [
    {
      id: '101',
      username: 'alice',
      domain: null,
      created_at: recentDate(2),
      email: 'alice@gmail.com',
      ip: '2001:db8::1',
      ips: [{ ip: '2001:db8::1', used_at: recentDate(0) }],
      confirmed: true,
      suspended: false,
      silenced: false,
      disabled: false,
      approved: true,
      invite_request: 'I have been part of the fediverse since 2018 and would love to join this community.',
      role: { id: '1', name: 'Admin', permissions: '255', color: '', highlighted: false },
      account: {
        id: '101',
        username: 'alice',
        display_name: 'Alice',
        locked: false,
        bot: false,
        created_at: recentDate(2),
        statuses_count: 12,
        followers_count: 4,
        following_count: 5,
        note: '<p>Hello</p>',
        url: `${MOCK_BASE}/@alice`,
        avatar: `${MOCK_BASE}/avatars/alice.png`,
        avatar_static: `${MOCK_BASE}/avatars/alice.png`,
        header: `${MOCK_BASE}/headers/alice.png`,
        header_static: `${MOCK_BASE}/headers/alice.png`,
        last_status_at: null,
        fields: [],
      },
    },
    {
      id: '102',
      username: 'spambot',
      domain: null,
      created_at: recentDate(1),
      email: 'spambot@gmail.com',
      ip: '2001:db8::2',
      ips: [{ ip: '2001:db8::2', used_at: recentDate(0) }],
      confirmed: true,
      suspended: false,
      silenced: false,
      disabled: false,
      approved: true,
      invite_request: null,
      role: null,
      account: {
        id: '102',
        username: 'spambot',
        display_name: '',
        locked: false,
        bot: true,
        created_at: recentDate(1),
        statuses_count: 0,
        followers_count: 0,
        following_count: 0,
        note: '',
        url: `${MOCK_BASE}/@spambot`,
        avatar: '',
        avatar_static: '',
        header: '',
        header_static: '',
        last_status_at: null,
        fields: [],
      },
    },
    {
      id: '103',
      username: 'newjoiner',
      domain: null,
      created_at: recentDate(0),
      email: 'newjoiner@example.com',
      ip: '2001:db8::3',
      ips: [{ ip: '2001:db8::3', used_at: recentDate(0) }],
      confirmed: true,
      suspended: false,
      silenced: false,
      disabled: false,
      approved: false,
      invite_request: 'I am a researcher interested in distributed social networks and federated platforms.',
      role: null,
      account: {
        id: '103',
        username: 'newjoiner',
        display_name: 'New Joiner',
        locked: false,
        bot: false,
        created_at: recentDate(0),
        statuses_count: 0,
        followers_count: 0,
        following_count: 0,
        note: '',
        url: `${MOCK_BASE}/@newjoiner`,
        avatar: '',
        avatar_static: '',
        header: '',
        header_static: '',
        last_status_at: null,
        fields: [],
      },
    },
  ]
}

let mockAccounts = defaultMockAccounts()

// GET /api/v1/accounts/:id/statuses — used by scorer when statuses_count > 0
app.get('/api/v1/accounts/:id/statuses', (_req: Request, res: Response) => {
  res.json([])
})

// GET /api/v1/accounts/:id/following — used by scorer for firstFollowBskyBridgy signal
app.get('/api/v1/accounts/:id/following', (_req: Request, res: Response) => {
  res.json([])
})

// GET /api/v1/admin/accounts
app.get('/api/v1/admin/accounts', (_req: Request, res: Response) => {
  res.json(mockAccounts)
})

// GET /api/v1/admin/accounts/:id
app.get('/api/v1/admin/accounts/:id', (req: Request, res: Response) => {
  const account = mockAccounts.find(a => a.id === req.params.id)
  if (!account) { res.status(404).json({ error: 'Record not found' }); return }
  res.json(account)
})

// POST /api/v1/admin/accounts/:id/action
app.post('/api/v1/admin/accounts/:id/action', (req: Request, res: Response) => {
  const account = mockAccounts.find(a => a.id === req.params.id)
  if (!account) { res.status(404).json({ error: 'Record not found' }); return }
  res.json({ ...account, ...(req.body as object) })
})

// POST /api/v1/admin/accounts/:id/approve
app.post('/api/v1/admin/accounts/:id/approve', (req: Request, res: Response) => {
  const account = mockAccounts.find(a => a.id === req.params.id)
  if (!account) { res.status(404).json({ error: 'Record not found' }); return }
  res.json(account)
})

// POST /api/v1/admin/accounts/:id/reject
app.post('/api/v1/admin/accounts/:id/reject', (req: Request, res: Response) => {
  const account = mockAccounts.find(a => a.id === req.params.id)
  if (!account) { res.status(404).json({ error: 'Record not found' }); return }
  res.json({})
})

// POST /api/v1/admin/accounts/:id/unsuspend
app.post('/api/v1/admin/accounts/:id/unsuspend', (req: Request, res: Response) => {
  const account = mockAccounts.find(a => a.id === req.params.id)
  if (!account) { res.status(404).json({ error: 'Record not found' }); return }
  res.json(account)
})

// --- Admin reports ---

// GET /api/v1/admin/reports
app.get('/api/v1/admin/reports', (_req: Request, res: Response) => {
  res.json([])
})

// --- Federation / email / IP block lists ---
// email_domain_blocks and ip_blocks return empty arrays; nothing under test
// needs them seeded. domain_blocks and domain_allows are stateful (below):
// IFTAS e2e tests need to seed pre-existing blocks/allows to exercise
// conflict detection, and to see blocks the app itself creates/updates/deletes.

app.get('/api/v1/admin/email_domain_blocks', (_req: Request, res: Response) => {
  res.json([])
})

app.get('/api/v1/admin/ip_blocks', (_req: Request, res: Response) => {
  res.json([])
})

// --- Domain blocks / allows (stateful) ---
// Mirrors Mastodon's own REST::Admin::DomainBlockSerializer field names and
// its create-conflict behavior (a POST for a domain that already has a block
// 422s with `existing_domain_block`, regardless of the requested severity —
// see Api::V1::Admin::DomainBlocksController#create/#conflicts_with_existing_block?
// in Mastodon's own source) so iftas-sync.ts's 422-recovery path, including
// the PUT-based severity upgrade, is exercised for real over HTTP rather
// than only in mocked unit tests.

interface MockDomainBlock {
  id: string
  domain: string
  severity: string
  reject_media: boolean
  reject_reports: boolean
  private_comment: string | null
  public_comment: string | null
  obfuscate: boolean
  created_at: string
}

let mockDomainBlocks: MockDomainBlock[] = []
let mockDomainAllows: { id: string; domain: string; created_at: string }[] = []
let nextBlockId = 1
let nextAllowId = 1

// POST /mock-control/domain-blocks — replace the full seeded block list
// (e.g. to pre-block a domain at a given severity before an IFTAS refresh,
// to exercise the "already blocked" conflict/upgrade paths).
app.post('/mock-control/domain-blocks', (req: Request, res: Response) => {
  const blocks = req.body as Partial<MockDomainBlock>[]
  mockDomainBlocks = blocks.map((b) => ({
    id: b.id ?? String(nextBlockId++),
    domain: b.domain!,
    severity: b.severity ?? 'suspend',
    reject_media: b.reject_media ?? false,
    reject_reports: b.reject_reports ?? false,
    private_comment: b.private_comment ?? null,
    public_comment: b.public_comment ?? null,
    obfuscate: b.obfuscate ?? false,
    created_at: b.created_at ?? new Date().toISOString(),
  }))
  res.json({ ok: true })
})

// POST /mock-control/domain-allows — replace the full seeded allow list.
app.post('/mock-control/domain-allows', (req: Request, res: Response) => {
  const allows = req.body as Partial<{ id: string; domain: string; created_at: string }>[]
  mockDomainAllows = allows.map((a) => ({
    id: a.id ?? String(nextAllowId++),
    domain: a.domain!,
    created_at: a.created_at ?? new Date().toISOString(),
  }))
  res.json({ ok: true })
})

app.get('/api/v1/admin/domain_blocks', (_req: Request, res: Response) => {
  res.json(mockDomainBlocks)
})

// POST /api/v1/admin/domain_blocks — 422s with the existing block (matching
// Mastodon's own ExistingDomainBlockErrorSerializer shape) if this exact
// domain already has one, exactly like the real create endpoint does
// regardless of whether the new severity is stricter.
app.post('/api/v1/admin/domain_blocks', (req: Request, res: Response) => {
  const { domain, severity, reject_media, reject_reports, private_comment, public_comment, obfuscate } = req.body as Partial<MockDomainBlock>
  const existing = mockDomainBlocks.find((b) => b.domain === domain)
  if (existing) {
    res.status(422).json({ error: `${domain} is already blocked`, existing_domain_block: existing })
    return
  }
  const block: MockDomainBlock = {
    id: String(nextBlockId++),
    domain: domain!,
    severity: severity ?? 'suspend',
    reject_media: reject_media ?? false,
    reject_reports: reject_reports ?? false,
    private_comment: private_comment ?? null,
    public_comment: public_comment ?? null,
    obfuscate: obfuscate ?? false,
    created_at: new Date().toISOString(),
  }
  mockDomainBlocks.push(block)
  res.json(block)
})

// PUT /api/v1/admin/domain_blocks/:id — used to upgrade an existing block's
// severity (see tryRecoverDuplicateBlock in iftas-sync.ts).
app.put('/api/v1/admin/domain_blocks/:id', (req: Request, res: Response) => {
  const block = mockDomainBlocks.find((b) => b.id === req.params.id)
  if (!block) { res.status(404).json({ error: 'Record not found' }); return }
  Object.assign(block, req.body as Partial<MockDomainBlock>)
  res.json(block)
})

// DELETE /api/v1/admin/domain_blocks/:id
app.delete('/api/v1/admin/domain_blocks/:id', (req: Request, res: Response) => {
  const before = mockDomainBlocks.length
  mockDomainBlocks = mockDomainBlocks.filter((b) => b.id !== req.params.id)
  if (mockDomainBlocks.length === before) { res.status(404).json({ error: 'Record not found' }); return }
  res.json({})
})

app.get('/api/v1/admin/domain_allows', (_req: Request, res: Response) => {
  res.json(mockDomainAllows)
})

// --- IFTAS list CSV exports ---
// refreshIftasList fetches each list's CSV directly from its configured URL
// (not through the Mastodon instance at all — see iftas-catalog.ts). For e2e
// tests IFTAS_CSV_BASE_URL is pointed at this mock server, so each list's
// csvUrl becomes `${MOCK_BASE}/mock-iftas/<listId>` instead of the real
// Google Sheets export.

const mockIftasCsv: Record<string, string> = {}

// POST /mock-control/iftas-csv/:listId — body: { csv: "<raw CSV text>" }.
// Use Mastodon's own admin-import CSV shape:
//   #domain,#severity,#reject_media,#reject_reports,#public_comment,#obfuscate
app.post('/mock-control/iftas-csv/:listId', (req: Request, res: Response) => {
  mockIftasCsv[String(req.params.listId)] = (req.body as { csv: string }).csv
  res.json({ ok: true })
})

app.get('/mock-iftas/:listId', (req: Request, res: Response) => {
  res.type('text/csv').send(mockIftasCsv[String(req.params.listId)] ?? '#domain,#severity,#reject_media,#reject_reports,#public_comment,#obfuscate\n')
})

// --- Instance info (proxied) ---

// GET /api/v2/instance also served via the proxy path /api/v2/instance
// (already handled above)

const server = http.createServer(app)
// Default keepAliveTimeout is 5 s, which is shorter than the gap between some
// test pairs in CI. When undici tries to reuse an expired keep-alive socket for
// a POST request it gets ECONNRESET and does not retry (POST is not idempotent),
// causing the auth callback to hang until AbortSignal.timeout fires. Setting a
// long timeout ensures connections outlive the full test run (~2 min).
server.keepAliveTimeout = 120_000
server.listen(PORT, () => {
  console.log(`Mock Mastodon listening on ${MOCK_BASE}`)
})
