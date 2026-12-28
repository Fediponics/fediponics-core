# Fediponics Core

The source-available core of [Fediponics](https://fediponics.com) — a
self-hostable Mastodon moderation app: per-instance bot scanning, account
scoring, reports, federation/blocklist management, and an admin dashboard. The
hosted commercial product (multi-tenant operator tooling, billing, etc.) is
built on top of this core. Licensed under the
[PolyForm Perimeter License](#license).

## What's inside

- `src/server/` — Express app (`createCoreApp`) and routers: auth/OAuth, scanner
  engine, scoring, bot-scanner, notifications, the Mastodon API proxy, encryption,
  SSRF guards, and SQLite access.
- `src/client/` — the React + Vite moderation dashboard (login, bot scanner,
  reports, accounts, federation, blocks, review/action logs, stats, settings).
- `src/shared/` — types and pure utilities shared across server and client.

## Requirements

- Node.js >= 26
- pnpm 10

## Run it

```sh
pnpm install
export FEDIPONICS_ENCRYPTION_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
export INSTANCE_DOMAIN=mastodon.example.com   # the single instance this app manages
pnpm dev         # Vite dev server (5180) + Express API (3100)
```

Open http://localhost:5180 and sign in with a Mastodon admin account. The OAuth
redirect URI defaults to `http://localhost:3100/auth/callback`.

This build is locked to a single instance: set `INSTANCE_DOMAIN` to your Mastodon
host (bare hostname, e.g. `mastodon.example.com`). Only that instance's admins and
moderators can sign in, and sign-in stays disabled until the variable is set.

## Running it? Say hi

Core doesn't report installs, so the only way we know you're running it is if
you tell us. Say hi in the
[welcome discussion](https://github.com/Fediponics/fediponics-core/discussions/23):
how setup went and what's missing both help decide what to improve. If you'd
rather not post publicly, message
[@fediponics on Mastodon](https://gardenstate.social/@fediponics).

## Develop

```sh
pnpm test        # run the test suite (vitest)
pnpm typecheck   # type-check server + client without emitting
pnpm lint
pnpm build       # build the client (dist/client) + server (dist/server)
pnpm start       # run the production build (serves the SPA + API on :3100)
```

The test suite spins up an in-process Express app from the core routers and runs
against an ephemeral SQLite database — no external services required.

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `FEDIPONICS_ENCRYPTION_KEY` | — | **Required.** Base64-encoded 32-byte AES key for encrypting credentials at rest. |
| `INSTANCE_DOMAIN` | — | **Required.** Bare hostname of the single Mastodon instance this app manages (e.g. `mastodon.example.com`). The app is locked to this host; sign-in is disabled until it is set. |
| `PORT` | `3000` | HTTP port |
| `NODE_ENV` | — | Set to `production` to enable secure cookies and static file serving |
| `APP_URL` | — | Public URL of the app (e.g. `https://admin.example.com`). Required in production for correct OAuth redirect URIs. |
| `TRUST_PROXY` | `1` in production, `false` otherwise | Passed to Express `trust proxy`. If you run behind a reverse proxy (nginx/caddy) but don't set `NODE_ENV=production`, set this explicitly to `1` — otherwise rate limiting and secure cookies won't see the real client IP/protocol. Set to `false` if not behind a reverse proxy. |
| `DB_PATH` | `./masto-admin.sqlite` | Path to the SQLite database file. |

## Notifications

The scanner can post a message to an external channel every time it — or you
manually — silences, freezes, or suspends an account. Configure channels in the
Notifications tab of the admin UI.

Four channel types are supported:

| Type | What you need |
|---|---|
| **Slack** | An [Incoming Webhook](https://api.slack.com/messaging/webhooks) URL (`https://hooks.slack.com/services/…`) |
| **Discord** | A channel webhook URL (`https://discord.com/api/webhooks/…`), created in Server Settings → Integrations → Webhooks |
| **Zulip** | A Slack-compatible incoming-webhook URL from a Zulip generic-webhook bot (`https://your-zulip/api/v1/external/slack_incoming?api_key=…&stream=…&topic=…`) |
| **Matrix** | A homeserver URL, a room ID, and a bot access token — see below |

Multiple channels of any type can be configured; each can be enabled or disabled
independently and tested with a one-off test message.

### Matrix setup

1. **Create a dedicated bot account** on any Matrix homeserver. Do not reuse a
   personal account.

2. **Get an access token** for the bot:

   ```sh
   curl -s -XPOST 'https://matrix.example.org/_matrix/client/v3/login' \
     -H 'Content-Type: application/json' \
     -d '{"type":"m.login.password","identifier":{"type":"m.id.user","user":"bot"},"password":"REPLACE_ME"}'
   ```

   Copy the `access_token` from the response. Treat it like a password.

   **Do not log out the device this token belongs to** — logging out
   invalidates the token and the bot will stop working.

3. **Create or choose a room** for notifications, invite the bot account, and
   wait for it to be a member (the bot auto-accepts if it has permission to
   join).

4. **Get the room ID** — this is the `!opaque:server.name` form, not the
   `#alias:server.name` form. In Element: Room Settings → Advanced → Internal
   room ID.

5. In the Notifications tab, click **+ Add channel**, choose **Matrix**, and
   enter:
   - **Homeserver URL** — the `https://` base URL of the homeserver (e.g.
     `https://matrix.example.org`).
   - **Room ID** — the internal ID starting with `!`.
   - **Access token** — the bot token from step 2.

The app posts messages as `m.notice` (the Matrix convention for bot messages)
so clients do not generate notification sounds or badges for them.

## Rate limits

Mastodon enforces rate limits per OAuth token: **300 requests per 5-minute
window** per token (the per-account limit of 1,500/5 min is higher and rarely
binding). Since the scanner and the interactive admin session share the same
token, their request counts are pooled.

### Scanner budget per run

A scan of N accounts reserves budget for the worst case, not the typical
case — every account has posts and follows (triggering both scoring
fetches), the invite-chain check runs on all of them, and every one ends in
an action:

| Phase | Requests (worst case) |
|---|---|
| Initial data (instance info, accounts list, action logs) | 3–5 |
| Scoring fetches per account — statuses + first-following, with default signals enabled (`src/shared/scanner-signal-configs.ts`) | up to 2N |
| Invite-chain check per account (enabled by default) | up to N |
| Action POST per account (reserved per account scanned, not just flagged ones) | up to N |
| Interactive-session reserve | 100 |
| **Worst-case total** | **~4N + 100** |

For the default batch size of 80 accounts that's up to ~420 requests —
already over the entire 300-request window on its own. The scanner
proactively checks this before processing accounts (`needed` in
`src/server/scanner.ts`): if fewer than that many requests remain, the run
is deferred until the window resets. In practice most runs use well under
the worst case (not every account has posts/follows, and most aren't
flagged), but it means a scan can defer far more often than the numbers
might suggest if you're picturing the typical case rather than the
reserved-budget one. If a 429 is received mid-run the scanner pauses
automatically until the window resets.

### Recommendation

If your instance is large or actively moderated, consider authorizing a
dedicated scanner token (separate OAuth session for the same admin account) so
scanner and interactive use get independent 300-req budgets.

## License

[PolyForm Perimeter License 1.0.1](./LICENSE). You're free to self-host,
fork, and modify this code. What it doesn't allow is giving it to others in
any form that competes with it — hosted service, downloadable product,
whatever — even for free. Want to do that? Get in touch about a commercial
license.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup, testing, and
architecture notes.

Pull requests here are reviewed and merged directly into this repo. Core is
also embedded in a private monorepo that builds Fediponics' hosted product
on top of it; merged changes get synced into that private repo (and,
occasionally, a private-repo change to shared core code gets synced back out
here) — you don't need to do anything for that part.

First-time contributors will be asked by a bot to sign the
[Contributor License Agreement](./CLA.md) on their first pull request — it's a
short, one-time comment, not a separate document to fill out. This is what
lets your contribution get folded into Fediponics' closed-source product too,
rather than being limited to just this repo.
