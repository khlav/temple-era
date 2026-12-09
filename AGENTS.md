# AGENTS.md

Workspace-level guidance for coding agents in the `temple-era` monorepo.

This is the canonical instruction file — **edit this one**. `CLAUDE.md` beside it
is a one-line `@AGENTS.md` import and holds no content of its own, because Claude
Code reads `CLAUDE.md` rather than `AGENTS.md`. Never put instructions in a
`CLAUDE.md`: they would be invisible to every other agent.

## ⚠️ Read the app-level file too

Each app has its own `AGENTS.md` with rules that apply only inside it:

- **`apps/web/AGENTS.md`** — Next.js app: architecture, tRPC/Drizzle, API surface, DB schema
- **`apps/bot/AGENTS.md`** — Discord bot: handlers, gateway behaviour, Discord.js patterns

Nested files load *lazily* — only once a file in that subtree is read. So when you
start working in `apps/web` or `apps/bot`, **read that app's `AGENTS.md` first**
rather than relying on it having been picked up. If you are touching both apps,
read both.

**Maintenance Rule**: changes to workspace layout, root tooling, or cross-app
contracts belong in this file. App-specific changes belong in the app's own
`AGENTS.md`. A user-facing change to the bot or the site (a slash command, an
automatic bot behavior, a page, a permission) also updates
`agent/skills/temple-features/SKILL.md` in the same PR — that is what Templar
tells users the bot and site can do.

## Scope discipline

- Implement exactly what was asked. Don't add labels, headers, extra UI chrome, or
  side cleanups that weren't requested — propose them instead and let the user decide.
- If an approach depends on a capability you haven't confirmed (an undocumented API, a
  bot reading data it may not have access to), verify the capability first — cite the
  actual doc, log output, or code that shows it's real — before writing code against it.
  Guessing at an unverified pattern has cost a full feature branch before.

## What this repo is

A pnpm + Turborepo workspace holding two previously separate applications, both histories preserved:

| Path | Package | Deploys to |
|---|---|---|
| `apps/web` | Next.js 16 web app — the database owner and every API surface. Live at [temple-era.com](https://www.temple-era.com) | **Vercel** |
| `apps/bot` | Discord gateway bot — a thin client over four of the five `/api/discord/*` endpoints the web app owns (the fifth, `proxy`, serves Templar) | **Northflank** (Docker) |
| `packages/contracts` | `@temple-era/contracts` — Zod schemas for the `/api/discord/*` wire contract, imported by both apps | — (compiled into each) |
| `packages/wcl` | `@temple-era/wcl` — Warcraft Logs URL and report-ID parsing, imported by both apps | — (compiled into each) |
| `packages/softres-blocks` | `@temple-era/softres-blocks` — the pure logic behind the SoftRes Discord posts: the public SR embed and the weekly "SR Admin Tokens" block (render, parse, merge, lockout weeks). Both apps write that one Discord message and edit it by parsing the other's text, so the format lives here once. No discord.js, no fetch — each app owns its own transport | — (compiled into each) |

The two apps deploy independently to different platforms. Nothing in this repo couples their release cycles.

## Shared packages must be compiled

Anything in `packages/` is consumed as **built output** (`dist/`), never as raw TypeScript.
This is not a style preference — the two apps disagree on module resolution:

| App | `module` | `moduleResolution` | Emits |
|---|---|---|---|
| `apps/web` | `ESNext` | `Bundler` | `noEmit` |
| `apps/bot` | `Node16` | `Node16` | `dist/` |

The usual raw-source internal package works for Next.js via `transpilePackages` but **silently
breaks the bot**, whose `tsc -p tsconfig.prod.json` emits only `src/`. So a shared package must:

- compile with `tsc` to `dist/`, and set `"type": "module"`
- expose an `exports` map with both `types` and `default`
- use **`.js`-suffixed relative imports** in its own source — required by `Node16`, accepted by
  `Bundler`

Four consequences that are easy to miss:

1. **Give the package a `prepare` script that compiles it.** pnpm runs `prepare` for every
   workspace project on `pnpm install`, and that is the *only* thing that builds `dist/` on
   Vercel. Vercel's Root Directory is `apps/web`, so its Build Command's `pnpm build` resolves
   to that app's `next build` — **not** the root turbo task — and nothing else in the pipeline
   would compile the package. Without `prepare` the deploy fails with
   `Module not found: Can't resolve '@temple-era/contracts'`.
2. **Declare the dependency in the consuming app's `package.json`.** Vercel's Skip Deployments
   reads the workspace graph; an undeclared import means web builds get skipped when only the
   package changes.
3. **Add the manifest to `apps/bot/Dockerfile`** (one `COPY` line per package — a glob would
   flatten them into one directory) and make sure the build step filters with `{./apps/bot}...`.
   The braces are load-bearing: `"./apps/bot..."` parses as a plain path and silently selects
   the bot alone. The Docker install runs `--ignore-scripts`, so `prepare` does **not** cover
   this one.
4. **Build packages before the per-app steps in CI.** Both app jobs invoke each app's script
   directly rather than going through turbo, so nothing else honours `^build`. `prepare` also
   covers this, but the explicit step keeps the dependency visible and survives anyone adding
   `--ignore-scripts` to the install.

Background: `docs/monorepo-migration-plan.md` **R3**.

## Commands

Run from the repo root; Turborepo fans out to both apps and caches aggressively.

```bash
pnpm install          # install the whole workspace
pnpm build            # build both apps    ⚠️ see warning below
pnpm typecheck        # tsc --noEmit in both apps
pnpm lint             # oxlint across both apps
pnpm test             # vitest across apps/web, apps/bot, packages/wcl and packages/softres-blocks
pnpm format:fix       # oxfmt across both apps
```

Everyday commands work from the root without filters:

```bash
pnpm dev              # web dev server (the common case)
pnpm dev:bot          # bot with hot reload
pnpm dev:all          # both at once via Turborepo
pnpm db:studio        # any db:* script — all forward to apps/web
pnpm db:local:up      # local Postgres container (the dev database)
pnpm db:local:deploy  # migrate it
pnpm db:local:seed    # populate it
```

`db:*` scripts are web-only passthroughs: there is one database and `apps/web`
owns it. `dev` deliberately means *web only* — `dev:all` starts both, which is
rarely what you want.

**Dev runs against a local Docker Postgres** (`docker-compose.yml`, port 55432), not
Supabase — Supabase bills egress and `db:clone-prod` moves every row, so cloning is
now an explicit escape hatch rather than the routine path. The seed reads only ~25 raid
log IDs from prod and rebuilds the rest from the Warcraft Logs API. Full details in
`apps/web/AGENTS.md` → "Local development database".

For a script with no root alias, there are short prefixes rather than
hand-typing the package name (note it is `temple-era-web`, singular "raid",
inherited from the original repo and easy to typo):

```bash
pnpm web preview          # = pnpm --filter temple-era-web preview
pnpm bot start            # = pnpm --filter temple-era-bot start
```

### Database migrations are NOT part of `build`

`pnpm build` compiles only. Migrations run through an explicit script:

```bash
pnpm --filter temple-era-web db:deploy    # drizzle-kit migrate + kill idle connections
```

This was split apart during the monorepo migration (Phase 2). Previously it lived in the
web app's `postbuild`, which meant every `git push` — via the pre-push build hook — ran
migrations against a real database.

> ⛔ **Deployment consequence.** Because `build` no longer migrates, any deploy pipeline
> must call `db:deploy` itself. The Vercel Build Command must be:
>
> ```bash
> pnpm build && pnpm --filter temple-era-web db:deploy
> ```
>
> If it isn't, deploys will ship code against an un-migrated database and fail silently at
> runtime rather than at build time.

`drizzle-kit migrate` emits PostgreSQL `NOTICE` lines ("schema already exists, skipping").
Those are **not errors** — check the exit code, not the output.

## Toolchain

Single versions, pinned at root. Do not re-declare these in an app manifest.

- **Node** `>=24.0.0 <25.0.0` (`.nvmrc` → 24.18.1), **pnpm** `9.15.1` via `packageManager`
  - Node 24 "Krypton" is the Active LTS line; 22 "Jod" went into maintenance in Oct 2025.
  - The `engines.node` range is what Vercel actually deploys on — it **overrides** the
    Node version set in Vercel's project settings, so this field is the source of truth
    and the dashboard does not need changing.
  - Bumping the major means editing five manifests, `.nvmrc`, and `apps/bot/Dockerfile`
    together. With `engine-strict=true` a missed one fails the install rather than
    shipping a mismatch, which is the intent.
- `engine-strict=true` in `.npmrc` — a wrong Node version fails the install rather than shipping a mismatch
- **oxlint + oxfmt** for both apps, configured by the root `.oxlintrc.json`. The bot was migrated off ESLint + Prettier in Phase 2.
- **lefthook** is the only git hook manager. The bot's husky setup was removed — if you reintroduce husky, the two will fight over `.git/hooks` and one will silently stop running.
- **Turborepo** task graph in `turbo.json`

`.git-blame-ignore-revs` lists the bulk oxfmt reformat. Enable it locally:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

### Windows and worktrees

- **MAX_PATH** can break `pnpm install`/build in a fresh worktree on Windows — pnpm's
  virtual store nests deeply. If install or build fails on path-length errors, relocate
  the pnpm virtual store (or move the worktree closer to a drive root) rather than
  fighting individual failures.
- A new worktree has **no `node_modules`** — run `pnpm install` before any build or
  before the pre-push hook runs.
- Verify a branch's ticket ID against the ticket tracker **before** branching — an ID typo forces the
  PR to be closed and reopened under a new number once the mismatch is caught.

## Secrets — Doppler is the source of truth

**Both apps get their secrets from Doppler.** There is no root `.env`, and
`apps/web` has no `.env` at all.

**One project, `temple-era`, for both apps.** Values shared between web and bot —
`TEMPLE_WEB_API_TOKEN`, `DISCORD_BOT_TOKEN`, `DISCORD_RAID_LOGS_CHANNEL_ID` —
exist once, so they cannot drift. They previously lived in two projects and did.

| Config | Feeds |
|---|---|
| `dev` | local development for both apps (`doppler run`) |
| `dev_personal` | a branch config of `dev` for the **local Docker database** — overrides only `DATABASE_URL`/`DATABASE_MIGRATION_URL` (and your own `SUPERADMIN_DISCORD_IDS`), inheriting the rest. See `apps/web/AGENTS.md` → "Local development database". |
| `stg` | Vercel **Preview** (native Doppler sync) |
| `prd` | Vercel **Production** (native sync) **and** the Northflank secret group (via GitHub Action) |

`NORTHFLANK_ACCESS_TOKEN` is deliberately **not** in Doppler — it is CI
infrastructure rather than app config, so it lives as a plain GitHub repo secret
and never syncs into Vercel.

`ISSUE_WEBHOOK_URL` and `ISSUE_WEBHOOK_TOKEN` follow the same reasoning: they
back `pr-merged-webhook.yml` and `pr-opened-webhook.yml`'s shared delivery
mechanism (`.github/scripts/notify-webhook.sh`), consumed by neither app at
runtime, so they're plain GitHub repo secrets rather than Doppler entries.
The `ISSUE_` prefix names what these two workflows actually feed today (the
ticket-sync automation) — `notify-webhook.sh` itself stays fully
generic, since each workflow maps the secret into its own local
`WEBHOOK_URL`/`WEBHOOK_TOKEN` env vars before invoking it, so a future,
unrelated event type can still reuse the same script under its own
appropriately-named secret pair rather than being forced under the `ISSUE_`
name.

### First-time setup

```bash
doppler login                                    # browser, GitHub SSO
cd apps/web && doppler setup --no-interactive    # reads doppler.yaml
cd ../bot  && doppler setup --no-interactive     # same project, same config
```

Nothing to obtain from a teammate. Then use the Doppler-backed scripts:

```bash
pnpm dev:doppler      # web dev server with secrets injected
pnpm db:studio        # (and every other db:* script)
```

### Why the two apps differ

Locally they behave identically: both run under `doppler run` and neither has a
`.env`.

They differ only in **how production gets its secrets**. Vercel has a native
Doppler integration and syncs automatically. **Northflank has none**, so
`apps/bot`'s two secret-group values are pushed by
`.github/workflows/sync-bot-secrets.yml` on deploy.

The bot's container has no Doppler dependency — it reads plain environment
variables from Northflank, so a Doppler outage cannot prevent it from starting.

### Adding a variable

1. Update the schema in `apps/web/src/env.js` (web) or `apps/bot/src/config/env.ts` (bot)
2. Add it to `apps/web/.env.example` or `apps/bot/env.example` — those stay as
   documentation of what each variable is for, which Doppler's UI does not capture
3. Set it in **every** Doppler config it applies to (`dev`, `stg`, `prd`). A value
   used by both apps is set once and both get it — that is the point of the single
   project.

Do not create a local `.env` for `apps/web`. It still works — Next.js loads it —
which is exactly the problem: the value then silently diverges from Doppler for
everyone else.

> **Never seed Doppler from `vercel env pull`.** It returns the literal string
> `[SENSITIVE]` for variables of type `sensitive`, which then syncs back to Vercel
> as though it were the real value. This corrupted four production secrets during
> the migration. Always assert that no value equals `[SENSITIVE]` after an import.

Three variables must agree across apps:

| Variable | Constraint |
|---|---|
| `TEMPLE_WEB_API_TOKEN` | Identical in `apps/web`, `apps/bot`, **and the external Templar bot**. Changing it is a three-way breaking change. |
| `DISCORD_BOT_TOKEN` | Same bot identity in both apps |
| `API_BASE_URL` (bot) | Must equal `NEXT_PUBLIC_APP_URL` (web) |

## Hard constraint: Templar

A third bot — separate from this repo, and **not** joining it — consumes `/api/v1/*` and `/api/discord/proxy/[discordId]` using the same `TEMPLE_WEB_API_TOKEN`.

**Never change the v1 REST wire formats, the proxy route, the OpenAPI spec (`apps/web/src/lib/openapi-registry.ts`), or the meaning of `TEMPLE_WEB_API_TOKEN`** without treating it as a breaking change to an external consumer you cannot see. This is a release gate, not a guideline.

One sanctioned exception so far: **TEMPLE-174** (2026-12) renamed the scope strings that v1
output carries (`/api/v1/capabilities`, the OpenAPI 403 descriptions) from `<resource>:manage` to
`<resource>:read`/`:edit`, with the owner's sign-off. Templar sees little use, so the bar was to
keep it *running* — routes, paths, token auth and response shapes are unchanged — not to keep
every string byte-identical.

## CI

`.github/workflows/ci.yml` runs on every PR and on pushes to `main`. A `changes`
job uses `dorny/paths-filter` to decide which app jobs run — see the workflow
file for the exact path list; anything shared (`packages/**`, the lockfile,
root config, or the workflow itself) forces both apps to run.

- **web**: lint → typecheck → test → build. Runs with `SKIP_ENV_VALIDATION=1` and **no database credentials** — possible only because `build` no longer migrates (see above). Vercel does the real env validation.
- **bot**: lint → typecheck → build → verify `dist/index.js` exists → import the built entrypoint to prove every module resolves. That last check matters because the bot uses `Node16` resolution with mandatory `.js` import extensions and `tsc` emits only `src/`, so a missing runtime dependency does not surface at build time.

A final `ci` job aggregates both and is the intended **required status check** for branch protection — it stays green when a job is legitimately skipped by the path filter, but fails if either actually fails. Do not mark `web` or `bot` required directly; a skipped job would block the PR forever.

`.github/workflows/discord-pr-notification.yml` announces merged PRs carrying the `user-facing` label. It derives a title prefix from the changed paths (`Website` / `Bot` / `Website + Bot` / `Repo`) so a bot PR is not announced as a website change.

`.github/workflows/dependabot-automerge.yml` turns on squash auto-merge for Dependabot PRs whose highest bump is patch or minor; branch protection still holds the merge until the required checks pass. Major bumps stay open for a human. It needs the repo's **Allow auto-merge** setting, and because a `GITHUB_TOKEN` merge triggers no other workflows, the post-merge CI run on `main` does not happen for these.

## Git conventions

These apply repo-wide; the app-level `AGENTS.md` files defer to this section.

**Never commit directly to `main`.** Branch names: `{type}/{kebab-description}` where type is `feature`, `fix`, `chore`, `refactor`, `hotfix`, `dev`, or `claude`. Enforced by the lefthook pre-push hook.

Include the corresponding ticket's lowercased identifier (project `TEMPLE`) right after the type: `{type}/{ticket-id}-{kebab-description}`, e.g. `chore/temple-10-rename-ci-job-display-names`. For ad hoc work with no filed ticket, use the literal placeholder `noticket` in the ticket-id slot, e.g. `chore/noticket-quick-fix`, rather than dropping the slot. Enforced by the same lefthook pre-push `branch-name` check as the `{type}/` prefix.

#### Ticket automation

`.github/workflows/pr-merged-webhook.yml` relays every merged PR's metadata
(title, body, branch name) to an external webhook that closes the
corresponding ticket — mirroring GitHub's "Closes #123" behavior.
`.github/workflows/pr-opened-webhook.yml` relays the same metadata on `opened`
and `edited` PR events (`edited` because a ticket ID can be added to the body
after the PR already exists) so the ticket can be advanced when a PR opens.
Nothing in this repo parses either payload; what the receiving end does with
them lives outside this repo. The PR-body convention that drives closing:

- **Single ticket** (the common case): nothing to do. The ticket ID already
  embedded in the branch name closes automatically on merge.
- **Additional ticket(s)** beyond the one in the branch: write
  `Closes TEMPLE-N` (or `Fixes`/`Resolves`, any tense) in the PR body for each
  one. `/ship` (`.claude/commands/ship.md`) does this automatically when it
  can infer that a PR resolves a ticket beyond its own branch's.
  **One `Closes TEMPLE-N` per ticket, each on its own line — never comma-joined**
  (`Closes TEMPLE-1, TEMPLE-2`). A comma-joined list has silently closed only the
  first ticket and left the rest open on a real PR.

Commits: `type(scope): description` — types `feat`, `fix`, `chore`, `refactor`, `hotfix`, `dev`. Enforced by `.lefthook/commit-msg/commit-msg.sh`.

**Scope commits to the app you touched**, since a reader cannot tell from the type alone:

| Changed | Scope | Example |
|---|---|---|
| `apps/web/**` only | feature area | `feat(raids): add attendance export` |
| `apps/bot/**` only | prefix with `bot/` | `fix(bot/handler): resolve thread parsing` |
| `packages/**` | package name | `feat(contracts): add proxy request schema` |
| Both, or root config | `repo` | `chore(repo): bump turbo` |

### PR titles

Name the concrete change and its surface, e.g. `signups: fix class/spec mapping for
hybrid specs`. Never use a vague label like "cleanup" or "consistency pass" — a title
that doesn't say what changed forces the user to write it themselves.

### Shipping

Say **"ship it"** to invoke `/ship` (`.claude/commands/ship.md`), which hands off
to `/fix-pr` (`.claude/commands/fix-pr.md`) for review iteration — see those
files for the full process, merge-authorization rules, and Greptile/Archon
handling.

#### Triggering Greptile on a PR

Greptile review is **opt-in**, not automatic. Add the **`greptile`** label to
get a review; without it, no review runs and no check appears at all —
`/fix-pr` should treat that as an inactive reviewer, not as an unavailable one.
`greptile.json` at the repo root lists it under `labels`, the include-filter
field. **`no-greptile` is no longer a valid label** — it did nothing under the
old opt-out config and does nothing now.

One other way, no label needed: commenting **`@greptileai`** triggers a review
on demand, including on a draft (draft PRs are otherwise never auto-reviewed,
label or not).

> ⚠️ **`greptile.json` overrides the dashboard settings, field by field, and is
> read from the PR's *source* branch** — so a change to it takes effect on the
> very PR that introduces it.
>
> `triggerOnUpdates: true` is load-bearing and must stay. It defaults to
> **false**, and `/fix-pr` depends on Greptile re-reviewing after each push:
> without it the loop would read round one's feedback forever and never see a
> fix land.

`ignorePatterns` excludes `pnpm-lock.yaml` and `docs/baselines/**` — both are
generated, and the baseline is deliberately frozen (see the Templar constraint),
so review comments on either are noise.

## Where to look next

- `docs/monorepo-migration-plan.md` — the migration this repo is the product of. Phases 3–7 are still open; the risk register (**R1**–**R10**) explains why several things here look the way they do.
- `docs/followups/legacy-access-booleans-cleanup.md` — what still has to happen before `isRaidManager` can leave the `/api/discord/check-permissions` response
- `apps/web/AGENTS.md` — web architecture, tRPC/Drizzle patterns, API surface, database schema
- `apps/bot/AGENTS.md` — bot handlers, Discord.js patterns, gateway behaviour
- `agent/README.md` — the skills Templar (the Discord agent) reads, and how the agent host consumes them
