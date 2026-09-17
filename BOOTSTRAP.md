# Bootstrapping the public core repo (one-time)

This folder is a **template** for the public mirror repo. Do it once, then use
`pnpm sync:public` from the private repo for all ongoing updates.

## 1. Create the public repo (kept PRIVATE until a license is chosen)

```sh
gh repo create fediponics-core --private --clone
# or create it on GitHub and clone it
```

## 2. Copy the template in (note the trailing `/.` — it includes dotfiles)

From the private repo root:

```sh
cp -r public-repo-template/. ../fediponics-core/
```

This brings over `package.json`, `tsconfig.json`, `vitest.config.ts`,
`eslint.config.js`, `.github/workflows/ci.yml`, `.github/workflows/cla.yml`,
`.gitignore`, `README.md`, `CLA.md`, and `LICENSE`. These files are owned by
the public repo from now on — the sync script never touches them.

In `.github/workflows/cla.yml`, replace the `<owner>` placeholder in
`path-to-document` with the actual GitHub org/user the repo is published
under, and create a `CLA_BOT_TOKEN` repo secret — a personal access token
(classic, `repo` scope) belonging to a bot/maintainer account, which the CLA
Assistant action uses to write signatures back to the `cla-signatures`
branch.

## 3. Do the first source sync

```sh
PUBLIC_DIR=../fediponics-core ./scripts/sync-public.sh
```

This mirrors `src/core/` into the public repo's `src/`. Then, in the public repo:

```sh
cd ../fediponics-core
pnpm install          # generates pnpm-lock.yaml — commit it
pnpm test             # sanity-check the suite runs standalone
pnpm build            # client (dist/client) + server (dist/server) build
git add -A && git commit -m "chore: bootstrap public core" && git push
```

The synced core includes a runnable app (`src/client` dashboard + `src/server`
entry via `createCoreApp`); `pnpm dev` boots it. See the template `README.md`.

## 4. Before going public

- [x] License chosen: PolyForm Perimeter License 1.0.0 (`LICENSE` + `package.json` `license` field set).
- [ ] Scan history for secrets (`gitleaks detect`). The sync uses a snapshot, so
      no private history is carried over — but verify the synced files are clean.
- [ ] Set the `<owner>` placeholder in `.github/workflows/cla.yml` and add the
      `CLA_BOT_TOKEN` secret (see step 2 above).
- [ ] Confirm CI is green on GitHub Actions, including the CLA Assistant workflow.
- [ ] Flip the repo to public.

## Ongoing workflow

All development stays in the private repo. To publish core changes:

```sh
pnpm sync:public            # commit the mirror locally for review
# or
PUSH=1 pnpm sync:public     # commit and push in one step
```

Outside contributions land as PRs on the public repo; re-apply them into
`src/core/` upstream, and the next sync carries them back.
