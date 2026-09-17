# Fediponics Core

The open-source core of [Fediponics](https://fediponics.com) — a self-hostable
Mastodon moderation app: per-instance bot scanning, account scoring, reports,
federation/blocklist management, and an admin dashboard. The hosted commercial
product (multi-tenant operator tooling, billing, etc.) is built on top of this
core.

> **Note:** This repository is a downstream mirror. Development happens in a
> private monorepo where this code lives under `src/core/`; changes are synced
> here. See [Contributing](#contributing) for how to propose changes.

## What's inside

- `src/server/` — Express app (`createCoreApp`) and routers: auth/OAuth, scanner
  engine, scoring, bot-scanner, notifications, the Mastodon API proxy, encryption,
  SSRF guards, and SQLite access.
- `src/client/` — the React + Vite moderation dashboard (login, bot scanner,
  reports, accounts, federation, blocks, review/action logs, stats, settings).
- `src/shared/` — types and pure utilities shared across server and client.

## Requirements

- Node.js >= 24
- pnpm 10

## Run it

```sh
pnpm install
export FEDIPONICS_ENCRYPTION_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
export INSTANCE_DOMAIN=mastodon.example.com   # the single instance this app manages
pnpm dev         # Vite dev server (5173) + Express API (3000)
```

Open http://localhost:5173 and sign in with a Mastodon admin account. The OAuth
redirect URI defaults to `http://localhost:3000/auth/callback`.

This build is locked to a single instance: set `INSTANCE_DOMAIN` to your Mastodon
host (bare hostname, e.g. `mastodon.example.com`). Only that instance's admins and
moderators can sign in, and sign-in stays disabled until the variable is set.

## Develop

```sh
pnpm test        # run the test suite (vitest)
pnpm typecheck   # type-check server + client without emitting
pnpm lint
pnpm build       # build the client (dist/client) + server (dist/server)
pnpm start       # run the production build (serves the SPA + API on :3000)
```

The test suite spins up an in-process Express app from the core routers and runs
against an ephemeral SQLite database — no external services required.

## License

[PolyForm Perimeter License 1.0.0](./LICENSE). You're free to self-host,
fork, and modify this code. What it doesn't allow is giving it to others in
any form that competes with it — hosted service, downloadable product,
whatever — even for free. Want to do that? Get in touch about a commercial
license.

## Contributing

Because the source of truth is the upstream private monorepo, pull requests here
are reviewed and then re-applied upstream; the next sync brings them back. Open
an issue or PR describing the change and it'll be picked up.

First-time contributors will be asked by a bot to sign the
[Contributor License Agreement](./CLA.md) on their first pull request — it's a
short, one-time comment, not a separate document to fill out. This is what
lets your contribution get re-applied upstream (see above) alongside code
that also feeds Fediponics' closed-source product, rather than being limited
to just this repo.
