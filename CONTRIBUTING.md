# Contributing to Fediponics Core

## Requirements

- Node.js 26+ (`.nvmrc` pins it; better-sqlite3 fails under Node 24 in tests)
- pnpm 10+

## Setup

```bash
pnpm install
cp .env.example .env
# Edit .env — at minimum, set FEDIPONICS_ENCRYPTION_KEY and INSTANCE_DOMAIN
# (see .env.example for generation instructions)
```

## Development

```bash
pnpm dev
```

Starts the Vite dev server on port 5180 and the Express API server on port 3100 concurrently.

## Project structure

```
src/
  client/     # React + Vite frontend
  server/     # Express backend
  shared/     # types and pure utilities shared across server and client
tests/        # Playwright e2e tests
```

## Testing

Unit tests (Vitest):

```bash
pnpm test
```

End-to-end tests (Playwright — requires the dev server to be running or starts it automatically):

```bash
pnpm test:e2e
```

Run e2e tests before committing any change that touches server routes or auth flows.

## Linting

```bash
pnpm lint
```

## Architecture notes

- Auth is sessionless — state is stored in SQLite and polled via `/auth/status`.
- This build is locked to a single Mastodon instance, set via `INSTANCE_DOMAIN`. Don't add code paths that assume multiple instances per deployment.
- There are two role layers: per-instance roles (Mastodon admin/moderator) and app-wide roles (owner/admin). Don't gate per-instance endpoints with app-wide role checks.
- OAuth tokens and API keys are encrypted with AES-256-GCM using `FEDIPONICS_ENCRYPTION_KEY`. Never log or expose raw tokens.

## Submitting changes

1. Fork the repo and create a branch off `main`.
2. Make your changes, write tests where applicable.
3. Run `pnpm test` and `pnpm test:e2e` to verify nothing is broken.
4. Open a pull request with a clear description of what changed and why.

See the main [README](./README.md#contributing) for how contributions are reviewed and synced with the private monorepo this core is also embedded in, and the CLA requirement.
