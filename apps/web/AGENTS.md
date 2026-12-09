# AGENTS.md — `apps/web`

Guidance for coding agents working in the **web app**.

> **Read the root `AGENTS.md` first.** It covers workspace layout, the shared toolchain,
> environment-variable rules, git/commit conventions, and the Templar constraint. This
> file covers only what is specific to `apps/web`.

**Maintenance Rule**: When making changes that affect this app's architecture, structure, commands, database schema, API endpoints, or common patterns, update this file. Workspace-level changes belong in the root `AGENTS.md` instead.

**Running commands**: most have a root alias (`pnpm dev`, `pnpm db:studio`). For
anything without one: `pnpm web <script>`, or `cd apps/web` first.

**Secrets come from Doppler — there is no `.env` here.** One-time setup:

```bash
doppler login && cd apps/web && doppler setup --no-interactive
pnpm dev:doppler
```

`.env.example` remains as documentation of what each variable is for; do not copy
it to `.env`. See the root `AGENTS.md` for the full picture.

## Project Overview

Temple Raids is a comprehensive raid management and attendance tracking system for Temple, a Horde guild on the Ashkandi server in World of Warcraft Classic. Built with the T3 Stack (Next.js 16, tRPC, Drizzle ORM, PostgreSQL), it provides a modern web interface for managing guild raids, tracking attendance over rolling 6-week periods, coordinating crafting resources, and planning raid compositions.

Live at: https://www.temple-era.com

## Development Commands

### Essential Commands

```bash
pnpm dev              # Start development server (Turbopack — the Next 16 default)
pnpm dev:standard     # Start development server on Webpack instead (`next dev --webpack`)
pnpm build            # Build for production
pnpm start            # Start production server
pnpm preview          # Build and start production server locally
```

**A dev server is usually already running** (port 3000, or 3001 if 3000 is taken).
Don't start, restart, or kill one unless the user asks — `curl -s http://localhost:3000`
(or `:3001`) to check whether one's already up, or ask the user to verify a page for you.

### Database Commands

```bash
pnpm db:push          # Push schema changes to database (development)
pnpm db:generate      # Generate migration files
pnpm db:migrate       # Run migrations
pnpm db:deploy        # Run migrations + kill idle connections (deploy step)
pnpm db:studio        # Open Drizzle Studio (database GUI)
```

**`db:deploy` is not part of `build`.** Migrations used to run via `postbuild`; Phase 2 of the monorepo migration split them apart so builds never mutate a database. Any deploy pipeline must invoke `db:deploy` explicitly — see the root `AGENTS.md` for the required Vercel Build Command.

### The two-file migration layout

`drizzle/` rests on a two-migration base, and new work appends after it as normal:

- **`0000_baseline.sql`** — pure `drizzle-kit generate` output: every table, column, enum, PK, FK and
  index from `schema.ts`. Never hand-edit it.
- **`0001_custom_objects.sql`** — everything `schema.ts` cannot express, at its final state: the
  `views` schema and its 8 reporting views, the `unaccent` extension + `f_unaccent` + its functional
  index, the database timezone, the `reports_readonly`/`templar` roles and their grants, the
  raid-plan trigger functions and triggers, and the seed/reference rows (2 system roles, ~115
  recipes). **Anything of that kind belongs here or in a later hand-written migration, never in a
  generated one** — `schemaFilter: ["public"]` means a regenerate would silently drop it.

This replaced a 52-file chain (TEMPLE-135) that had grown to 4.8MB, almost entirely from one
full-schema snapshot per migration. That chain also could not be replayed from scratch, so
`db:clone-prod` had been the only way to build a database.

Drizzle decides what to apply from a **watermark** — the newest `created_at` in
`drizzle.__drizzle_migrations` — and never re-checks historical hashes. Two consequences worth
knowing: already-migrated databases skip both files (their watermark is newer than either `when` in
`meta/_journal.json`), and editing an already-applied migration cannot disturb them.

Scaffold a hand-written migration with `pnpm db:generate --custom --name=<slug>` rather than adding
the file and journal entry by hand. It stamps `when` with the current time, which is what puts the
migration _above_ prod's watermark so it actually runs — the two base files are deliberately below
it. `0002_templar_statement_timeout.sql` is the worked example.

### Local development database (the normal path)

Dev runs against a **local Postgres container**, not Supabase. From the repo root:

```bash
pnpm db:local:up        # start postgres:17 on localhost:55432 (waits for healthy)
pnpm db:local:deploy    # apply migrations to it
pnpm db:local:seed      # populate it (see below)
pnpm db:local:psql      # a v17 psql shell inside the container
pnpm db:local:reset     # destroy the volume and start clean
```

Secrets come from the Doppler **`dev_personal`** config, whose `DATABASE_URL` /
`DATABASE_MIGRATION_URL` point at that container; everything else it inherits from `dev`. The
committed `doppler.yaml` still says `dev`, so the `db:local:*` scripts pass `--config dev_personal`
explicitly. Run `doppler setup --config dev_personal` if you want it as your local default.

**Seeding** (`apps/web/scripts/seed/seed-local.ts`) reads only the ~25 newest raid log **IDs** from
prod — a few KB — and rebuilds everything else locally: the roster/fight data comes from the
Warcraft Logs API, and the rest (families, recipe knowledge, bench credit, signup snapshots, raid
plan templates, plans, world buffs, achievements) is synthetic. The ID list is cached, so re-seeding
never touches prod at all; `--refresh-ids` re-queries it. It refuses to run against a non-local
`DATABASE_URL`. Useful flags: `--count=N`, `--seed=N`, `--skip-harvest`, `--no-shift-dates`,
`--no-achievements`.

Imported raid dates are shifted forward so the newest lands today, because the dashboard, the
`views.tracked_raids_*` / `views.primary_raid_attendance_l6lockoutwk` views, and the rare-recipes
"active raider" badge are all windowed on recent lockout weeks. `--no-shift-dates` keeps the real
historical dates.

Re-running the seed is safe (log imports upsert, synthetic tables are cleared first), but **raising
`--count` on an existing database leaves mixed dates** — the shift is computed from the newest raid,
which is already "today" from the previous run, so the newly-imported older logs keep their real
dates. Pair a bigger `--count` with `db:local:reset` for a coherent set.

### Cloning PROD to DEV (escape hatch — costs real money)

`pnpm db:clone-prod` copies **all** application data from PROD to DEV (`public`, `views`, `drizzle`;
Supabase-managed schemas excluded). Supabase bills data egress and this moves every row, so it is no
longer the routine way to get a dev database — prefer the local container above. Reach for it only
when you specifically need real production data.

**Prerequisites:** `pg_dump`, `pg_restore`, and `psql` must be v17 to match the server, and
`DATABASE_PROD_URL` must be set. (`pnpm db:local:psql` gives you a v17 client without installing
one.)

### Code Quality Commands

```bash
pnpm lint             # Run oxlint
pnpm lint:fix         # Run oxlint with auto-fix
pnpm typecheck        # Run TypeScript type checking
pnpm format           # Check oxfmt formatting
pnpm format:fix       # Fix oxfmt formatting
```

### Pre-commit Hooks

Hooks are managed by **lefthook** from the repo root (`lefthook.yml` + `.lefthook/`) and cover both apps. See the root `AGENTS.md` for the full description.

**Important**: `pnpm db:deploy` runs `drizzle-kit migrate`, which outputs PostgreSQL `NOTICE` messages (e.g., "schema already exists, skipping"). These are **not errors** — they are normal idempotent migration notices. Only check the exit code to determine success.

`db:deploy` runs `scripts/db/assert-migration-connection.mjs` first, which connects to
`DATABASE_MIGRATION_URL` and exits non-zero with the host and the actual cause if it cannot.
`drizzle-kit migrate` renders progress as a spinner and writes a connection failure into that same
line, so an unreachable database reaches a build log as nothing but
`[⣻] applying migrations... ELIFECYCLE Command failed with exit code 1`. On 2026-11-18 a suspended
Supabase staging project surfaced only as a Vercel "deployment has failed", and the hour it cost
went into application code that was fine. The preflight names the common Supabase causes apart — a
paused project, a stale project ref, bad credentials, an unresolvable host — because they point
somewhere different. It never runs migrations; `drizzle-kit migrate` still does.

`pnpm build` compiles only and never touches the database. It does still validate
the environment via `@t3-oss/env-nextjs`, so run it under Doppler:

```bash
pnpm --filter temple-era-web exec doppler run -- pnpm exec next build
```

To compile with no secrets at all (what the pre-push hook does):

```bash
SKIP_ENV_VALIDATION=1 pnpm build
```

That flag is declared in `turbo.json` as `globalPassThroughEnv` — Turborepo 2.x
runs in `strict` env mode and would otherwise filter it out before the task sees it.

## Architecture Overview

### Tech Stack

- **Next.js 16**: React framework with App Router (RSC), Turbopack by default
- **tRPC**: End-to-end typesafe APIs between client and server
- **Drizzle ORM**: Type-safe database operations with PostgreSQL
- **NextAuth.js**: Authentication with Discord OAuth (v5 beta)
- **Tailwind CSS + shadcn/ui**: Styling with Radix UI components
- **TanStack Query**: React Query for data fetching and caching
- **Zod**: Runtime validation and type safety
- **PostHog**: Product analytics (optional, via URL rewrites). Custom events go through
  `posthogSafe.capture` (`src/utils/posthog.ts`) with a name from `ANALYTICS_EVENTS`
  (`src/lib/analytics-events.ts`) — title-cased "Feature: Action", e.g. "Achievement Reveal: Opened";
  property keys snake_case
- **dnd-kit**: Drag and drop for raid planning
- **date-fns**: Date manipulation and timezone handling

### Path Aliases

- `~/*` maps to `./src/*`
- `@/components/*` maps to `./src/components/*`

### Project Structure

See `src/` for the directory layout — organized by feature under `components/`,
`server/api/routers/`, `server/db/models/`, `lib/`, `hooks/`, etc.

### Key Architectural Patterns

#### Data Flow

1. **Client-side**: React components use tRPC hooks (`api.router.procedure.useQuery()`)
2. **tRPC Layer**: Type-safe procedures in `src/server/api/routers/`
3. **Database Layer**: Drizzle ORM queries with database views for complex queries
4. **External APIs**: Warcraft Logs (GraphQL), Battle.net (REST), Discord, and Raid Helper via OAuth/API keys

#### Authentication & Authorization

- Discord OAuth via NextAuth.js (v5 beta)
- Session-based authentication
- Scope-based access control with three tRPC procedure types:
  - `publicProcedure` - No authentication required
  - `protectedProcedure` - Requires authenticated user
  - `scopedProcedure(...scopes)` - Requires the session to hold every listed scope
  - `adminProcedure` - Legacy; retained only for `recipe.ts` catalog management
- Permission scopes are defined in `src/lib/scopes.ts` and mirrored by the `scope` Postgres enum.
  **One vocabulary for everything** (TEMPLE-174): roles, tRPC, the v1 API, the Discord bot and MCP
  all check these strings.
  - Each resource has `<resource>:read` and `<resource>:edit`, and **edit includes read**:
    `raidlog`, `raidplan`, `character`, `worldbuff`, `achievement`, `userpermissions`.
    `softres:read` and `sql:read` (MCP's `query_sql`) have no edit level.
  - `templar:access` and `api-token:access` are on/off capability gates.
  - `public:read` is everything public. Every user holds it by default (`DEFAULT_MEMBER_SCOPES`),
    and logged-out visitors are treated as holding it. It is never assigned to a role.
- **Check with `can(holder, SCOPE.X)`**, never `scopes.includes(...)`: `can` applies the implied
  scopes. Gate a query on `SCOPE.X_READ` and a mutation on `SCOPE.X_EDIT`. **A query that writes**
  (e.g. `importAndGetRaidLogByRaidLogId`, which re-imports a report) gates on edit and is listed in
  the test's `WRITING_QUERIES`.
  `src/server/api/__tests__/scope-matrix.test.ts` fails on a raw check, on a query gated at edit or
  a mutation gated at read, and on any role whose access on any gate differs from the frozen
  pre-TEMPLE-174 baseline (`__tests__/fixtures/scope-gates-before-temple-174.json`).
- Site pages and nav still gate on the **edit** level (e.g. `/raid-manager` needs
  `raidplan:edit`): read-only grants work through tRPC queries and v1 GETs, but no page offers a
  read-only view yet.
- The role editor stores one level per resource (None / Read / Edit); `normalizeRoleScopes()` drops
  a read its edit already implies.
- Scopes are granted via roles (`role`/`user_role` tables); `resolveUserAccess()` in
  `src/server/services/access-service.ts` is the single chokepoint that resolves a user's
  effective scopes and derives the legacy `isRaidManager`/`isAdmin` compatibility booleans
- Discord user ID is the primary identifier

#### Database Schema

- **Core Tables**: `raids`, `raid_logs`, `characters`, `raid_log_attendee_map`, `raid_bench_map`
- **Raid Planning Tables**: Defined in `raid-plan-schema.ts` for composition planning
- **Character Mapping**: Characters can be linked to a "primary" character for consolidated attendance
- **Database Views**: Complex queries are materialized as views (e.g., `primary_raid_attendance_l6_lockout_wk`)
- **Attendance Calculation**: 6-week rolling window based on raid dates and attendance weights
  - **Cancelled-raid credit** (TEMPLE-172): in a completed lockout week with no creditable raid
    (`attendance_weight > 0`) for Naxx, AQ40, BWL or MC, every raider gets that zone's default
    weight (`~/lib/raid-weights.ts`), still under the 3-per-week cap. "Raider" means a creditable
    raid, attended or bench, in the 6 completed weeks. It is calculation only, never raid rows.
    Two places implement it and must stay in step: `views.primary_raid_attendance_l6lockoutwk`
    (`drizzle/0007`), which every attendance % reads, and `getWeeklyPrimaryCharacterAttendance`
    (the heatmap grid, via `~/lib/cancelled-raid-credit.ts`). The weighted-attendance achievement
    deliberately does not apply it.
- `templar_enabled` on `auth_user` — user opt-in for the Templar Discord bot proxy
- `api_token_encrypted` on `auth_user` — AES-256-GCM encrypted copy of the API token, used exclusively by the proxy

#### External API Integration

- **Warcraft Logs (WCL)**: Fetches raid logs via GraphQL API
  - OAuth client credentials flow
  - Queries in `src/server/api/wcl-queries.ts`
  - Helpers in `src/server/api/wcl-helpers.ts`
- **Battle.net**: Fetches character data (configured via OAuth)
- **Discord Bot**: Lives in this monorepo at `apps/bot`; communicates via the REST API endpoints in `src/app/api/discord/`
  - Helper functions in `src/server/api/discord-helpers.ts`
  - Changing any `/api/discord/*` request or response shape is a contract change — update `apps/bot` in the same PR
- **Raid Helper**: Integration for raid scheduling via `RAID_HELPER_API_KEY`. Signup
  history is periodically snapshotted via QStash — see "Scheduled Jobs (QStash)" below

#### Component Patterns

- Server Components by default (Next.js 16 App Router)
- Client Components marked with `"use client"` directive
- Streaming with React Suspense for data fetching
- Skeleton loaders for loading states
- Toast notifications for user feedback
- Drag and drop via dnd-kit for raid planner

#### Search Functionality

- Global quick launcher: Cmd/Ctrl+K to open (context in `src/contexts/global-quick-launcher-context.tsx`)
- Advanced search syntax for recipes: supports OR, AND, profession filters, etc.
- Search implementation in `src/server/api/routers/search.ts`

#### Raid plan caching and live updates (TEMPLE-150)

Raid plans are the site's biggest source of database egress: on raid night, raid leads edit a
plan while most of the raid keeps it open and alt-tabs back to it constantly. So nothing re-reads
a whole plan unless it has changed.

- **Version = `raid_plan.updated_at`.** Touch triggers bump it on any change to the plan's
  roster, groups, encounters, notes, assignments or AA slots (`drizzle/0006`). **A new raid-plan
  child table needs a trigger there too**, or edits to it will be served stale.
- **Server cache, one entry per part (TEMPLE-161):** `getById` and `getPublicById` read a small
  header row (visibility, versions, editor names) live on every call. The heavy, viewer-agnostic
  content comes from `getRaidPlanContent` (`src/server/services/raid-plan-content.ts`), cached in
  parts, each keyed on its own version column so an edit re-reads only its own part: the roster
  (`raid_plan.roster_updated_at`), the layout, meaning the encounter rows and groups
  (`layout_updated_at`), the default/trash AA template and slots (`default_aa_updated_at`), and
  each encounter's assignments, AA slots and notes (that encounter's entry in
  `raid_plan.encounter_content_versions`). Every version lives on the plan row, so a trigger only
  ever locks that row: putting encounter versions on encounter rows let bulk edits deadlock.
  Before the split, every raid-night edit re-read the whole plan, ~190 times an hour. The triggers
  move the versions, so there is no `revalidateTag` to call from mutation sites. The client still
  gets one whole plan, so nothing client-side knows about the parts. Cached values go through JSON:
  keep `Date` fields out of the content.
- **Clients poll `raidPlan.getVersion`, not the plan.** It returns one timestamp; a private plan
  needs `raidplan:read`. The editor (`use-raid-plan-mutations.ts`) polls it every 5s, and the
  public view checks it on focus and every 60s. Either one refetches the full plan only when the
  version differs from the loaded plan's `lastModifiedAt`. Don't put `refetchInterval` or
  refetch-on-focus back on the plan queries themselves.
- Personal layers on the public view (the viewer's characters, "view as") are separate small
  per-user queries, never part of the cached content.
- Trade-off: a character's class or primary changed elsewhere shows in a cached plan only after
  the plan's next roster edit, or the 24h cache expiry.

#### Achievements catalog cache (TEMPLE-151)

The list of visible achievements and their tiers is the same for every viewer, so
`getDisplayCatalog` / `getPublicCatalog` take it from `getVisibleAchievementDefs`
(`src/server/services/achievement-catalog-cache.ts`, `unstable_cache`, tag `achievement-catalog`).
Per-family data — earned tiers, earned hidden achievements — is still read live.

- Only the app's own `db` goes through the cache; an injected client (tests, transactions) reads
  directly, so `achievement-queries.ts` keeps its injected-db convention.
- Any in-app write to `achievement` / `achievement_tier` calls
  `invalidateAchievementCatalogCache()` (`achievement-service.ts` does). The bootstrap/seed script
  runs outside Next and can't bust the cache, so after reseeding definitions the visible list can
  lag by up to the 1h fallback.

#### User access cache (TEMPLE-165)

The session callback resolves a user's scopes on every signed-in request, so `resolveUserAccess`
(`src/server/services/access-service.ts`) reads role scopes and the Discord account id through
`unstable_cache` (tag `user-access`, 15-minute fallback). Superadmin is still decided against
`SUPERADMIN_DISCORD_IDS` on every call, so the break-glass path is never cached.

- **Every write to `role` or `user_role` must call `invalidateUserAccessCache()`**, or a revoked
  permission keeps working until the fallback. `user-access-cache-guard.test.ts` fails on a
  function or procedure that writes either table without calling it.
- It expires with `revalidateTag(tag, { expire: 0 })`, not the `"max"` profile the other caches
  use: `"max"` serves the stale value once more while it refreshes.
- Signing in expires that user's entry (`invalidateUserAccessCacheForUser`), so logging out and back
  in always picks up a role change.

#### World-buff enrichment cache and achievement recalcs (TEMPLE-163, TEMPLE-164)

- The world-buff page's character, family, Discord-link and last-raid lookups are cached
  (`getEnrichmentData` in `world-buff-service.ts`, refreshed by raid writes via `ATTENDEE_TAG`,
  1h fallback). A character rename, new primary or account link shows there within the hour.
- `publishAchievementEvaluate` collapses every trigger for a raid within one half-hour clock
  window into a single QStash message, delivered just after the window ends. Awards land 2 to 32
  minutes after an import, not seconds.

## Development Workflow

### Branch, commit, and PR rules

See the root `AGENTS.md` — branch naming, commit format, the `/ship` process, and the `user-facing` label are workspace-wide and documented there once.

### Parallel Implementation

When implementing features that span independent layers, consider spawning parallel sub-agents via the Task tool rather than working sequentially. This is most valuable when backend and frontend changes don't depend on each other being completed first.

**When to suggest parallel agents:**

- Feature touches both a tRPC router/Drizzle query **and** a React component or hook
- Schema changes + UI changes that can be designed against a shared interface
- Any task where 2+ files in different areas of the codebase need independent changes

**Typical parallel split for this stack:**

- **Backend agent**: tRPC router (`src/server/api/routers/`), Drizzle schema/queries (`src/server/db/`)
- **Frontend agent**: React components (`src/components/`), hooks (`src/hooks/`), pages (`src/app/`)
- **Types agent** (optional): Shared Zod schemas, TypeScript interfaces that both layers need

After sub-agents complete, validate interface alignment with `pnpm typecheck` before committing.

When proposing a plan for a multi-layer feature, explicitly call out which work can be parallelized and offer to spawn agents for each stream.

#### PR Description Formatting

- Use _italics_ for inline code references instead of backticks (better readability in GitHub)
- Follow the PR template structure
- Be crisp and concise - Keep descriptions brief and to the point
- Focus on key changes - What was added, fixed, or improved (2-4 bullet points max)
- Use bullet points for easy scanning (limit to essential items only)
- Include technical context only when necessary for understanding (avoid implementation details unless critical)
- Keep each template section brief
- Avoid repetition - Don't restate what's already clear from the title or commit message
- User-focused - Prioritize what users will see/experience over technical implementation details

### Environment Setup

**Prerequisites:**

- Node.js 24.x (required: `>=24.0.0 <25.0.0`, `.nvmrc` → 24.18.1)
- pnpm 9.x (`packageManager: pnpm@9.15.1`)

Required environment variables:

- `DATABASE_URL` - PostgreSQL connection string
- `AUTH_SECRET` - Generate with `npx auth secret` (optional in dev, required in prod)
- `AUTH_DISCORD_ID` & `AUTH_DISCORD_SECRET` - Discord OAuth
- `WCL_CLIENT_ID`, `WCL_CLIENT_SECRET`, `WCL_OAUTH_URL`, `WCL_API_URL` - Warcraft Logs API
- `BATTLENET_CLIENT_ID`, `BATTLENET_CLIENT_SECRET`, `BATTLENET_OAUTH_URL` - Battle.net API
- `TEMPLE_WEB_API_TOKEN` - For Discord bot integration
- `DISCORD_BOT_TOKEN` - Discord bot token
- `DISCORD_RAID_LOGS_CHANNEL_ID` - Discord channel for raid logs
- `DISCORD_RAID_SR_CHANNEL_IDS` - Comma-separated SR channel IDs
- `DISCORD_RAID_HELPER_BOT_ID` - Raid Helper bot user ID
- `DISCORD_SERVER_ID` - Discord server/guild ID
- `DISCORD_SOFTRES_TOKEN_THREAD_ID` - (optional) the SoftRes Token thread, same id the bot uses; `POST /api/v1/softres` needs it
- `RAID_HELPER_API_KEY` - Raid Helper API key
- `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY` - Upstash QStash (see "Scheduled Jobs (QStash)" below); shared across `dev`/`stg`/`prd`

Optional:

- `NEXT_PUBLIC_POSTHOG_ENABLED` - Enable PostHog analytics ("true")
- `NEXT_PUBLIC_POSTHOG_KEY` - PostHog API key
- `NEXT_PUBLIC_APP_URL` - Application URL
- `NEXT_PUBLIC_RESTRICTED_NAXX_ITEMS_URL` - URL to restricted items spreadsheet
- `NEXT_PUBLIC_RAID_POLICY_URL` - Discord link to the raid attendance/loot policy channel
- `GOOGLE_SITE_VERIFICATION` - Google site verification token
- `DISCORD_WEBHOOK_PUBLIC_KEY` - Discord webhook verification
- `DISCORD_RAID_HELPER_ARCHIVE_CHANNEL_ID` - Excludes this channel from `fetchScheduledEvents()` (see "Scheduled Jobs (QStash)" below) — Raid Helper's events list otherwise returns every event ever posted, unfiltered by age

Environment variables are validated at build time via `@t3-oss/env-nextjs` with Zod. Set `SKIP_ENV_VALIDATION=1` to bypass (useful for Docker builds). See `.env.example` for full list.

### Code Quality Standards

#### TypeScript

- Strict mode enabled with `noUncheckedIndexedAccess`
- Use proper type definitions (avoid `any`)
- Prefer type inference where clear
- Use Zod schemas for validation

#### React

- Prefer functional components with hooks
- Server Components by default, `"use client"` only when needed
- Use React Query/tRPC hooks for data fetching
- Follow existing component patterns
- **Query freshness defaults** (`src/trpc/query-client.ts`, TEMPLE-151): `staleTime` is 5 minutes
  and `refetchOnWindowFocus` is off. Raiders alt-tab constantly, and the old defaults (5s, refetch
  on focus) re-ran every query on the open page each time. Mutations still `invalidate()` what
  they change, and that refetches right away whatever the `staleTime`. What it delays is data
  changed by someone else (another user, the bot): that shows up after a navigation once the
  data is 5 minutes old, or a reload. A query that must stay live sets its own
  `refetchOnWindowFocus` / `refetchInterval`, and should poll a cheap version check rather than
  the data itself (see "Raid plan caching" above).

#### Database

- Use Drizzle ORM for all database operations
- Define schemas in `src/server/db/models/`
- Use database views for complex reporting queries
- Prefer transactions for multi-step operations
- Migrations are **not** part of `build` — run them explicitly via `pnpm db:deploy`
  (`drizzle-kit migrate`). See the `db:deploy` note above.
- Never conclude DB state — a null column, a "missing" row — is expected or historical
  without querying it directly. A prior session assumed null snapshot metadata was fine
  until a direct query showed it wasn't; read before concluding.
- Production writes/imports go through Drizzle, never raw SQL that bypasses column
  defaults (e.g. `id` generation) — a prior import did this and had to be rolled back.
  Validate against a single row before running a bulk import.
- The postgres-js client runs with `fetch_types: false` (TEMPLE-151 — its per-connection
  `pg_type` lookup was the largest query by rows on prod). So Postgres arrays arrive as raw
  strings like `"{1,2}"`. Typed Drizzle array columns still parse, but a raw `sql<T[]>`
  aggregate must use `json_agg`, never `array_agg`.
- Each new database connection costs ~4 KB of egress in TLS and startup before its first query, so
  the client keeps connections for 2 minutes idle and 30 minutes total (`src/server/db/index.ts`).
  Shortening either brings back one new connection per request (TEMPLE-157).

#### Styling

- Use Tailwind CSS utility classes
- Follow shadcn/ui component patterns (config in `components.json`)
- Use class-variance-authority (cva) for component variants
- Responsive design with mobile-first approach

#### Never set `Content-Encoding` on a response

Next **strips** `content-encoding` from a Route Handler's `Response` (it is in `FORBIDDEN_HEADERS`
in `next/dist/server/send-response.js`, added in 16.4.5) and does **not** decompress the body. So a
handler that gzips its own payload ships raw gzip bytes labelled `application/json`, and every
caller dies on `JSON.parse`. That is exactly what the 16.4.1 → 16.4.6 bump did on 2026-11-18: the
tRPC route and `src/lib/compression.ts` (all seven `/api/discord/*` routes) had both been
hand-gzipping since long before, so the site's client-side queries and the Discord bot broke
together, with a 200 and a plausible content-type on every response.

Vercel compresses responses at the edge on its own. Return `NextResponse.json(...)` and let it.
Hand-rolled compression also defeats streaming — the tRPC route had to buffer each batch with
`response.text()` to compress it.

#### Post-deploy smoke test

`.github/workflows/post-deploy-smoke.yml` runs after every **production** deploy goes live and
asserts that the site returns JSON a client can parse —
`pnpm web smoke` runs the same script (`scripts/smoke/assert-json-responses.mjs`) against any
`SMOKE_BASE_URL`.

It exists because nothing else here reads a response body. CI builds with no database, the
migration preflight proves the database answers, Vercel reports the build: all of which were green
throughout the outage above, which answered 200 with correct data for 22 hours.

Two things about it are deliberate:

- **No secrets.** It uses public routes plus the `/api/discord/*` *unauthenticated* path, which
  returns `{"error":"Unauthorized"}` through the same response helper the bot's real calls use. A
  smoke test that needed a token would mean duplicating a Doppler secret into GitHub.
- **It waits for the build it deployed.** The production alias moves a moment after the deploy
  reports success, so the script polls `/api/health` until it sees the deployed SHA. Without that
  it could pass against the build it replaced and prove nothing. `/api/health` is public and
  returns `{ status, commit, environment }`; `commit` is `VERCEL_GIT_COMMIT_SHA`, null locally. If
  it ever reports null in production, the script warns and still runs the assertions rather than
  failing a healthy deploy.

Preview deployments are not covered — their URLs sit behind Vercel Authentication and answer 302
to everything. Testing those would need a Protection Bypass for Automation secret.

#### API Design

- Use tRPC for internal APIs (client <> server)
- Use Next.js API routes for external integrations (Discord bot)
- Validate all inputs with Zod
- Use proper error handling and meaningful error messages

## Discord Bot Integration

The website provides REST API endpoints for the Discord bot at `apps/bot`:

- `POST /api/discord/create-raid` - Creates raid from WCL URL
- `POST /api/discord/check-permissions` - Checks user permissions
- `POST /api/discord/update-raid` - Updates existing raid data
- `POST /api/discord/update-bench` - Updates raid bench assignments
- `POST /api/discord/resolve-softres-event` - Resolves a softres.it raid id to its zone plus the upcoming Raid Helper events naming it (SoftRes has no date of its own)
- `POST /api/discord/proxy/{discordId}` - Proxies a v1 API call on behalf of an opted-in user (requires `templarEnabled = true` on target user)
- All require `Authorization: Bearer {TEMPLE_WEB_API_TOKEN}` header
- Helper functions in `src/server/api/discord-helpers.ts`

**A Warcraft Logs report with no encounter data is a "not yet", not an error.** A link posted at the
pull comes back from WCL with `zone`, `fights` and `masterData` all null. `RaidReportDataShaper`
(`src/server/api/wcl-helpers.ts`) throws `WclReportIncompleteError` for it, the import procedure turns
that into a tRPC `PRECONDITION_FAILED`, and `create-raid` answers `{ success: false, logIncomplete:
true, reportTitle }` so the bot can open the thread and retry instead of going silent. Nothing is
written: a zoneless `raid_log` would give its raid attendance weight 0 and silently credit nobody.
Relatedly, `GetWCLGraphQLQuery` now **throws** on a failed WCL call — it used to return `{ error }` with
no `data`, which the shaper then dereferenced into an unreadable `TypeError`, so a WCL outage and a
malformed report were indistinguishable.

**Request and response shapes live in `@temple-era/contracts`** (`packages/contracts`), not in
the route files. Each handler parses its body with the request schema and annotates its 200
payload with the matching `*Result` type, so a shape change that the bot has not been updated
for is a typecheck failure rather than a runtime surprise. `check-permissions` returns `scopes`
in addition to the legacy `isRaidManager` — new consumers should gate on `scopes`; see
`docs/followups/legacy-access-booleans-cleanup.md`.

## MCP server (TEMPLE-173)

`/mcp` is a remote MCP server (stateless Streamable HTTP, `@modelcontextprotocol/server` v2 plus
`mcp-handler`'s `withMcpAuth`), protected by an OAuth 2.1 authorization server this app runs itself
on top of the NextAuth Discord login. Nothing about the site's own login changes.

- **Endpoints:** `/.well-known/oauth-protected-resource[/mcp]` (RFC 9728),
  `/.well-known/oauth-authorization-server` (RFC 8414), `POST /oauth/register` (RFC 7591, public
  clients only), `/oauth/authorize` (consent page), `POST /oauth/token` (authorization_code with
  PKCE S256, refresh_token rotated on every use), `POST /oauth/revoke` (RFC 7009). Issuer and
  resource are built from the request's own host, so previews advertise themselves.
- **Who can connect:** holders of `api-token:access` (`MCP_CONNECT_SCOPE`), the same people who
  can make a personal API token: the Raid Manager and Admin system roles (Admin since
  `drizzle/0010`). Losing it ends every connection at the next request or refresh.
  `api-token:access` does not count towards the legacy `isRaidManager` flag, so Admins holding it
  do not start resolving as raid managers.
- **Per-connection limits:** the consent page offers None / Read / Edit per resource, capped at the
  user's own level **and** at the highest level any tool uses (`MCP_OFFERED_LEVELS`), so nobody
  grants an Edit no tool can use; `public:read` is always on. The server action re-caps whatever
  the browser posts. The grant is stored on `oauth_connection`, and
  every request runs with `expand(grant) ∩ expand(live scopes)` (`~/lib/mcp-scopes.ts`), so a role
  change narrows connections at once. Capability gates are never granted to a connection.
- **Tools** (`~/server/mcp/tools.ts`) wrap existing tRPC procedures. A request's `McpServer`
  registers only the tools its scopes allow, and each call goes through the procedure's own
  scope gate with a session holding only those scopes. `mcp-tools.test.ts` fails if a tool's
  declared scope differs from its procedure's gate. **Adding a tool:** add it to `MCP_TOOLS`
  with the procedure it calls.
- **Raid-plan tools:** reads `list_raid_templates`, `get_raid_template` and `list_aa_slots` (slot
  names parsed from the plan's AA templates, with who is in each); edits `create_raid_plan`,
  `set_raid_plan_public`, `move_plan_character`, `swap_plan_characters`, `assign_aa_slot`,
  `remove_from_aa_slot`. Groups and positions are 1-based in the tools, 0-based in the procedures.
  `create_raid_plan` chains `raidHelper.getEventDetails` → `matchSignupsToCharacters` →
  `raidPlan.create` with the planner's own roster mapping (`~/lib/raid-plan-signup-import.ts`), and
  after a clone runs `applyAACarryForward`. An encounter-level move or swap first switches the
  encounter to its own groups (`updateEncounter`, which seeds them from the defaults once, under a
  lock on the plan row) and switches it back if the edit fails. No tool deletes plans or edits
  templates.
- **World-buff tools:** `list_world_buff_queue` (`worldBuff.getAll`, filtered by item/state in the
  tool) gives the `statusId`s; edits `schedule_world_buff`, `update_world_buff_assignment`,
  `cancel_world_buff_assignment`, `set_world_buff_state`, and `update_world_buff_entry`, which
  calls up to four procedures, not in one transaction: head switch first, so a refusal leaves the
  rest untouched; fields already at the asked value are skipped, so a retry is safe; and a failure
  names the fields already saved. No
  tool adds or deletes queue entries: `submitAvailability` is self-service for the signed-in user.
- **Client identity:** two ways. Dynamic registration (`POST /oauth/register`) gives a random
  `tmcp_client_…` id; the consent page says the app *named itself*. Or the client uses an https URL
  as its `client_id` (Client ID Metadata Documents, the MCP 2025-11-25 default): `/authorize`
  fetches that JSON (`~/server/oauth/client-metadata.ts`), stores it on `oauth_client`
  (`metadata_document`, `fetched_at`, refetched after 1h), and the consent page names the domain
  as verified. The fetch is SSRF-fenced: https only, every address connected to must be public
  (checked inside the socket's own DNS lookup, so rebinding cannot slip past), no redirects, 5s
  timeout, 16 KB cap. A loopback document is therefore refused even in dev.
- **Storage:** `oauth_client`, `oauth_connection`, `oauth_authorization_code`, `oauth_token`
  (`oauth-schema.ts`). Codes and tokens are stored only as SHA-256 hashes; a code or refresh
  token is spent in one conditional UPDATE. Replaying a spent code, or a rotated-out refresh
  token, means a secret leaked: the whole connection is revoked (`revokeReplayedConnection`).
- **Audit log:** every tool call is a row in `oauth_tool_call` (tool, arguments capped at 4,000
  characters, ok/error, duration), written by `recordToolCall`. A failed audit write is logged and
  never fails the call. `pruneToolCalls` deletes every connection's rows older than 90 days
  (disconnected and idle apps included), at most once an hour per server instance, triggered by any
  audited call or a profile-card view; no cron. Not granted to the `templar` SQL role.
- **Token rotation is atomic:** spending a code or refresh token and issuing its replacement happen
  in one transaction, so a failed insert leaves the old one usable instead of looking like reuse.
  `resource` is compared via `canonicalResource` (trailing slashes stripped) everywhere.
- Users list and disconnect their own connections, with each one's five latest calls, on the
  profile page (`profile.listMcpConnections` / `revokeMcpConnection`).
- **`query_sql`** (`~/server/mcp/sql-tool.ts`) is the one tool that is not a tRPC procedure: ad hoc
  read-only SQL, run as the `mcp_reports` login role (`drizzle/0012`), a member of
  `reports_readonly` only. So **the database decides what it can see**: the same explicit allow-list
  as Templar's SQL (see "Read-only SQL access"); anything else answers "permission denied". On top:
  a READ ONLY transaction locked by an initial SELECT, one statement per call, 10s timeout (also set
  on the role), 200 rows via a cursor. It is gated on its own scope, **`sql:read`** (`drizzle/0013`,
  no role holds it by default), not on the scopes of the data it reaches: ad hoc SQL can join and
  export whole tables, and the allow-list (today including private raid plans and hidden
  achievements) can grow. The consent page offers SQL only where `DATABASE_REPORTS_URL` is set,
  and the tool is listed only then. Setting it up per
  environment: give `mcp_reports` a password out-of-band (as for `templar`), then put its connection
  string in Doppler as `DATABASE_REPORTS_URL`. **A table granted to `reports_readonly` becomes
  queryable here too.**
- **How clients name it:** Claude takes the connector's name from `resource_name` in the protected
  resource metadata (`MCP_DISPLAY_NAME`, "Temple-Era.com"). `initialize` also returns a title,
  description, website and icons (the live site's favicons, even on previews).
- **The connector URL must be `https://www.temple-era.com/mcp`.** The apex domain 308-redirects to
  www, and clients drop `Authorization` on a cross-host redirect: the app authorizes, then every
  call is refused and it refreshes its token in a loop.
- `/mcp` answers CORS (`~/server/mcp/cors.ts`, any origin, no credentials: auth is a bearer token)
  and exposes `WWW-Authenticate` so browser clients can find the authorization server.

## External REST API

The website provides a versioned public REST API at `/api/v1/`:

- `GET /api/v1/openapi.json` - OpenAPI 3.0 spec (no auth)
- `GET /api/v1/me` - Authenticated user identity and linked character
- `PATCH /api/v1/me/templar` - Toggle Templar bot opt-in (raid managers/admins only)
- `GET /api/v1/characters` - Search/list characters (query params: `q`, `type`)
- `GET /api/v1/characters/by-name?names=` - Batch exact lookup by name (case + diacritic-insensitive, max 100)
- `GET /api/v1/characters/:id` - Character detail with family
- `GET /api/v1/characters/:id/attendance` - 6-week rolling attendance
- `DELETE /api/v1/characters/:id/primary` - Unlink character from its primary
- `PUT /api/v1/characters/:id/secondaries` - Set secondary characters
- `GET /api/v1/scheduled-raids` - Upcoming Raid Helper events with existing plan annotations
- `GET /api/v1/scheduled-raids/:eventId/signups` - Signups for a scheduled event with character matching and 6-week attendance (handles recurring events)
- `GET /api/v1/raid-plans` - List recent raid plans
- `POST /api/v1/raid-plans` - Create raid plan
- `GET /api/v1/raid-plans/:id` - Plan detail (`?include=encounters,encounterGroups,encounterAssignments,aaSlots`)
- `PATCH /api/v1/raid-plans/:id` - Update plan AA template
- `DELETE /api/v1/raid-plans/:id` - Delete plan
- `PUT /api/v1/raid-plans/:id/roster` - Bulk patch default roster positions
- `PATCH /api/v1/raid-plans/:id/roster/:planCharacterId` - Re-link roster slot to a DB character
- `PUT /api/v1/raid-plans/:id/aa-slots` - Bulk assign AA slots
- `PUT /api/v1/raid-plans/:id/encounters/:encounterId` - Update encounter settings
- `PATCH /api/v1/raid-plans/:id/encounters/:encounterId/roster` - Bulk patch encounter group assignments
- `POST /api/v1/raid-plans/:id/sync-signups` - Sync Raid Helper signups to roster
- `GET /api/v1/raid-templates` - List all raid templates (zone configs)
- `GET /api/v1/raid-templates/:zoneId` - Raid template detail with encounters and groups
- `PATCH /api/v1/raid-templates/:zoneId` - Update raid template
- `POST /api/v1/raid-templates/:zoneId/encounters` - Add encounter
- `PUT /api/v1/raid-templates/:zoneId/encounters/:encounterId` - Update encounter
- `DELETE /api/v1/raid-templates/:zoneId/encounters/:encounterId` - Delete encounter
- `POST /api/v1/raid-templates/:zoneId/encounters/reorder` - Bulk reorder encounters and groups
- `POST /api/v1/raid-templates/:zoneId/groups` - Create encounter group
- `PUT /api/v1/raid-templates/:zoneId/groups/:groupId` - Rename encounter group
- `DELETE /api/v1/raid-templates/:zoneId/groups/:groupId` - Delete encounter group
- `GET /api/v1/world-buffs/status` - List world-buff turn-in status (character×item submissions)
- `POST /api/v1/world-buffs/status` - Submit (create-or-update) a character's availability for an item; requires `worldbuff:edit` (unlike the site's own open self-service form — this path is for bulk/bot imports on someone else's behalf)
- `PATCH /api/v1/world-buffs/status/:id` - Set turn-in state (`ready_to_drop`/`dropped`); requires `worldbuff:edit`
- `GET /api/v1/world-buffs/assignments` - List scheduled turn-ins (`?state=active`, default; `?state=past` requires `worldbuff:read`, mirroring the tRPC router's own public/gated split)
- `POST /api/v1/world-buffs/assignments` - Schedule a turn-in; requires `worldbuff:edit`
- `PATCH /api/v1/world-buffs/assignments/:id` - Reschedule/re-link a turn-in (partial update); requires `worldbuff:edit`
- `DELETE /api/v1/world-buffs/assignments/:id` - Delete a scheduled turn-in (hard delete, no cancelled state); requires `worldbuff:edit`
- `POST /api/v1/achievements` - Create a custom (manual-grant) achievement, always hidden, exactly one tier; requires `achievement:edit`
- `POST /api/v1/achievements/:id/grant` - Grant a custom achievement's tier to a family by achievement ID (tier resolved automatically); requires `achievement:edit`

### SoftRes (Templar)

- `POST /api/v1/softres` - Creates a SoftRes SR the way the bot's `/sr` does (public "SRs : ..." post in a raid signup channel + admin link filed in the weekly Token-thread block), for Templar to call through the proxy on a user's behalf. Requires `softres:read`. Body: `zone` plus at most one of `date` (Eastern `YYYY-MM-DD`; the site finds that day's Raid Helper event for the zone), `eventId`, or `timestamp`; `channelId` is required unless `date`/`eventId` is given and must be one of `DISCORD_RAID_SR_CHANNEL_IDS`. The response never carries the admin link. Like `admin/connections` it is deliberately **not** in the OpenAPI spec, so the external Templar contract is unchanged (TEMPLE-132).
- Posts to Discord over REST (`src/server/services/softres-discord-service.ts`) using `@temple-era/softres-blocks` for what the embeds say. Needs `DISCORD_SOFTRES_TOKEN_THREAD_ID` (optional in the env schema; the endpoint answers 503 until it is set). Finding "the raid for this zone/day" is `src/server/services/softres-event-lookup.ts`, shared with `POST /api/discord/resolve-softres-event`.

### Creating SoftRes SRs, and hard reserves

All three creation paths — `POST /api/discord/ensure-softres` (automatic, off a Raid-Helper signup),
`POST /api/discord/create-softres` (the bot's `/sr`) and `POST /api/v1/softres` (Templar) — go through
the one `createSoftResRaid()` in `src/server/api/softres-client.ts`. Put anything that should be true of
every new SR there, not at a call site.

**Hard reserves** (TEMPLE-138) are a second POST, not part of the create. SoftRes's create form has no
hard-reserve field, so `createSoftResRaid()` follows the create with
`POST https://softres.it/raid/{id}/hardReserve`, body `{ items: [...] }`. Four things about that route
were established live and are easy to get wrong:

- **It replaces the whole set**, so always send the complete intended list — never a delta.
- **A session must open the admin link before it can set hard reserves** — including the session that
  created the raid. That one used to manage it already, until SoftRes changed it (TEMPLE-167); since then
  the POST got 403 and every new SR went out with no hard reserves. `createSoftResRaid()` therefore keeps
  its session, does `GET /raid/{id}?adminToken=<token>` with it, then posts, re-reading `Set-Cookie` after
  each step in case the session cookie was reissued.
- **A 2xx/3xx proves nothing.** SoftRes answers with redirects whether or not it applied the list, so
  success means `GET /api/raid/{id}` shows the items in `hard_reserves`. The whole step is retried once.
- **An item that doesn't drop in the raid's instance fails the whole call with 422**, leaving the stored
  set untouched. So one misfiled id disarms its entire zone rather than dropping one item —
  `src/lib/__tests__/softres-hard-reserves.test.ts` validates every id against
  `src/lib/item-mappings/*.json` for exactly that reason.
- **It must never throw.** By the time it runs, the admin token has been parsed and exists only in that
  function's locals; throwing would strand an SR nobody can administer. It reports
  `hardReservesApplied: false` instead, and callers log it.

The per-zone list is `src/lib/softres-hard-reserves.ts`, keyed by zone like `softres-create-instance-ids.ts`
beside it. Adding an item is a one-line change there — plus
`agent/skills/temple-features/SKILL.md`, which is what Templar tells raiders is hard-reserved.

### Admin

- `POST /api/v1/admin/connections` - terminate idle Supavisor backends on demand.
  Requires `userpermissions:edit`. The same cleanup runs on every deploy via
  `pnpm db:deploy`; this covers the gap between deploys. Deliberately **not**
  registered in the OpenAPI spec, so the Templar contract is unchanged.

### Discovery (TEMPLE-125)

The OpenAPI document is ~150 KB, larger than a bot's response cap, so these give a caller a way to
find routes without loading it. All three are additive and **deliberately not in the OpenAPI spec**, so
the Templar contract is unchanged.

- `GET /api/v1/endpoints` - compact index of every v1 route (method, path, summary, tags, auth, scopes),
  derived from the spec so it cannot drift; also lists the routes left out of the spec (`POST /softres`,
  `POST /admin/connections`) with `inSpec: false`. Filter with `?q=` (every term must match), `?tag=`,
  `?method=`. No auth, like the spec.
- `GET /api/v1/endpoints/spec?tag=<Tag>` - the OpenAPI document cut to one tag, with only the schemas it
  references. 400/404 responses list the valid tags. No auth.
- `GET /api/v1/capabilities` - which data domains Temple stores and which surfaces (REST, GraphQL, SQL)
  can read each, with the calling token's scopes applied to the write routes. Separates "not stored"
  (live-fetched, e.g. SoftRes) from "stored but not readable" (e.g. signup history). Needs a valid token.
  The registry is `src/lib/api-capabilities.ts`; `api-capabilities.test.ts` checks it against the real
  Drizzle tables, spec, GraphQL schema and the SQL grants in `drizzle/*.sql`, so **adding a table, a v1
  route or a GraphQL/SQL read surface means updating it** or that test fails.
- `src/lib/api-endpoint-index.ts` lists off-spec routes in `OFF_SPEC_ENDPOINTS`; a new v1 handler that is
  in neither the spec nor that list fails `api-endpoint-index.test.ts`.

**Auth:** Personal API tokens (`tera_<32-hex>`), generated from the profile page by raid managers and admins. Passed as `Authorization: Bearer <token>`. Tokens are stored as SHA-256 hashes in the DB.

**Key files:**

- `src/server/api/v1-auth.ts` - `validateApiToken()` helper used by all routes
- `src/lib/openapi-registry.ts` - Zod-to-OpenAPI registry and `buildOpenApiSpec()`
- `src/app/api/v1/` - Route handlers

## GraphQL API (v2)

A read-only GraphQL API at `GET|POST /api/v2/graphql`. Uses Pothos (code-first schema builder) + GraphQL Yoga.

**Auth:** Same Bearer token model as v1 (`Authorization: Bearer <token>`). All queries require a valid token.

**GraphiQL:** Available at `/api/v2/graphql` in development.

**Root queries:**

- `users(discordIds: [String!]!)` — look up users by Discord user ID; traverses to linked characters + attendance
- `character(id: Int!)` — single character; primary characters aggregate attendance across full family
- `characterFamily(primaryCharacterId: Int!)` — primary + all secondaries with aggregated attendance
- `characters(type: CharacterType, search: String)` — list non-ignored characters with optional filter
- `raids(zone: RaidZone, limit: Int, offset: Int)` — list raids newest-first with optional zone filter

**Key types:** User, Character, CharacterFamily, Raid, RaidLog, AttendanceReport (with flexible zone + week params), EarnedAchievement

**Achievements (TEMPLE-124):** `Character.achievements` and `CharacterFamily.achievements` return the achievements a family has earned (name, resolved description, scope, season, highest tier, every tier with `awardedAt`/`source`). Awards are keyed on the primary character, so a secondary returns its primary's. Earned only — a hidden achievement shows up once earned, the same rule as the character page. Read-only; there is no REST read route for achievements.

**Discovery:** `GET /api/v2/graphql/index?q=&type=` is a searchable one-line-per-field index of the schema (public, like `schema.graphql`). Field descriptions are what it searches, so give new fields a `description`.

**Key files:**

- `src/app/api/v2/graphql/route.ts` — Yoga route handler
- `src/server/api/v2/schema.ts` — schema assembly + root Query
- `src/server/api/v2/types/` — Pothos type implementations
- `src/server/api/v2/helpers/attendance.ts` — parameterized attendance computation
- `src/server/api/v2/helpers/lockout-weeks.ts` — Tuesday-anchored WoW lockout week logic

## Read-only SQL access

The `templar` login role, and since `0012` the `mcp_reports` login role behind MCP's `query_sql`
(both members of `reports_readonly`, migrations `0029`/`0030`), can `SELECT` an explicit
allow-list of tables — raids, attendance, recipes, raid plans, and (since `0051`) `achievement`,
`achievement_tier`, `achievement_award` and `season`. There is deliberately no `ALTER DEFAULT PRIVILEGES`, so a
new table is invisible to it until a migration grants it. The `auth_*` and access-control tables are never
granted. Keep `CAPABILITY_DOMAINS` (`src/lib/api-capabilities.ts`) in step; its test parses these grants.

## Scheduled Jobs (QStash)

This app has no in-process scheduler (it's serverless on Vercel) and is on the **Hobby**
plan, which only allows once-daily Vercel Cron — too coarse for anything time-sensitive.
Recurring/delayed work instead goes through **QStash** (Upstash's HTTP-based
scheduling/messaging service), whose Schedules aren't gated by Vercel's plan tier.

- **`POST /api/qstash/raid-helper-discovery`** — QStash-Schedule-triggered (every 30
  min). Polls Raid Helper's event list (`fetchScheduledEvents()` — excludes
  `DISCORD_RAID_HELPER_ARCHIVE_CHANNEL_ID` if set, since Raid Helper's API returns every
  event ever posted with no age limit of its own) and decides, per upcoming raid ×
  checkpoint (daily T-144h through T-24h, plus T-0), whether to schedule a precise one-off capture,
  reschedule one whose raid time changed, capture immediately if overdue-but-within-grace,
  or give up. Decision logic: `src/server/services/raid-helper-snapshot-checkpoints.ts`
  (`decideCheckpointAction`).
- **`POST /api/qstash/raid-helper-capture`** — QStash-message-triggered, fired at a
  single checkpoint's exact target time. Fetches current signups and inserts a snapshot
  row (`src/server/services/raid-helper-snapshot-capture.ts`).
- Both routes verify the inbound request via `verifyQstashRequest`
  (`src/server/services/qstash-verify.ts`), using
  `QSTASH_CURRENT_SIGNING_KEY`/`QSTASH_NEXT_SIGNING_KEY`. This is a hand-rolled wrapper
  around `@upstash/qstash`'s `Receiver` rather than the package's own
  `verifySignatureAppRouter` helper — that helper validates its signing keys eagerly at
  the point a route does `export const POST = verifySignatureAppRouter(...)`, which runs
  during `next build`'s page-data-collection step and throws when secrets are absent.
  This repo's CI and pre-push hook both build with `SKIP_ENV_VALIDATION=1` and no
  secrets, so that eager check breaks the build; constructing `Receiver` lazily inside
  the request handler (only evaluated at real request time, in a real deployment where
  secrets are present) avoids it.
  `QSTASH_TOKEN` is used by `src/server/services/qstash-client.ts` (the shared `Client`
  singleton) to publish/cancel messages and manage schedules.
- **`QSTASH_TOKEN`/`QSTASH_CURRENT_SIGNING_KEY`/`QSTASH_NEXT_SIGNING_KEY` are shared
  across `dev`/`stg`/`prd`** (same QStash account for all three, same pattern as
  `RAID_HELPER_API_KEY`/`DISCORD_SERVER_ID`) — the per-environment isolation boundary is
  each environment's destination URL and its own QStash `scheduleId`, not the
  credentials.
- **Provisioning the discovery Schedule is a manual, one-time-per-environment step**,
  not part of the deploy pipeline: `pnpm qstash:setup-discovery-schedule` (must run
  under `doppler run --config <dev|stg|prd>` — `DOPPLER_CONFIG` scopes the `scheduleId`
  per environment; a fixed `scheduleId` would let one environment's setup silently
  overwrite another's, since `schedules.create` upserts by `scheduleId` and all three
  environments share one QStash account).

## GitHub Automation

- **PR Template**: `.github/pull_request_template.md` structures PR descriptions
- **Discord Notifications**: `.github/workflows/discord-pr-notification.yml` sends notifications for merged PRs with the `user-facing` label
- **PR Merged Webhook**: `.github/workflows/pr-merged-webhook.yml` posts every merged PR's metadata (`action_type: "pr_merged"`) to an external webhook — no label gate, no app-side awareness of what consumes it. Currently powers ticket auto-close; see the root `AGENTS.md` Git conventions section for the PR-body convention that drives it.

## Common Patterns

### Adding a New tRPC Procedure

1. Define procedure in appropriate router in `src/server/api/routers/`
2. Use Zod for input validation
3. Add to router with proper authentication middleware (`protectedProcedure`, or `scopedProcedure("<scope>")` for a permission-gated surface)
4. Use in components via `api.router.procedure.useQuery()` or `useMutation()`

### Adding a New tRPC Router

1. Create router file in `src/server/api/routers/`
2. Import and register it in `src/server/api/root.ts`
3. Follow existing router patterns for consistency

### Creating a New Page

1. Add page in `src/app/` following App Router conventions
2. Use Server Components for initial data loading
3. Add to navigation in `src/components/nav/app-header.tsx`
4. Update global search in `src/server/api/routers/search.ts` if needed
5. Give `<Link>`s to dynamic pages `prefetch={false}`, lists especially (rosters, raid tables, attendee grids) and the nav. None of these routes has a `loading.tsx`, so a prefetch never made the click faster, but each one still hit the server: one person scrolling the roster cost ~200 renders and their DB queries (TEMPLE-153). Same reason the nav no longer calls `router.prefetch()` for every section on mount.
6. Link a raid page with `raidPath(raidId, name)` (`src/lib/slug.ts`), never a bare `/raids/<id>`. The page redirects every other form to `/raids/<id>/<slug>`, so a bare link costs a second render on every visit, crawlers included (TEMPLE-157).

### Adding Database Columns

1. Update schema in `src/server/db/models/`
2. Run `pnpm db:generate` to create migration
3. Run `pnpm db:push` (dev) or `pnpm db:migrate` (prod)
4. Update related TypeScript types and procedures

### External API Calls

- Use OAuth helpers in `src/server/api/oauth-helpers.ts`
- Cache access tokens appropriately
- Handle errors with proper user feedback
- Add retry logic for transient failures

### SoftRes Rules System

The SoftRes Scan feature validates character soft reserves against guild policies and attendance requirements.

**Architecture:**

- Rules defined in `src/server/services/softres-rules.ts`
- Rule types in `src/server/services/softres-rule-types.ts`
- UI rendering in `src/components/softres/softres-scan-table.tsx`

**Adding a New Rule:**

1. Define item ID constants (e.g., `ENDGAME_BWL_ITEMS`) at the top of `softres-rules.ts`
2. Create helper functions if needed (e.g., `hasEndgameBWLItem()`)
3. Define the rule object with:
   - `id`: Unique kebab-case identifier
   - `name`: Display name shown in badge
   - `description`: String or function returning description (support backtick-wrapped item names for highlighting)
   - `level`: `"info"`, `"highlight"`, `"warning"`, or `"error"`
   - `evaluate`: Function that returns true when rule applies
   - `icon`: Lucide icon name (e.g., "AlertTriangle", "XCircle", "Info")
4. Add rule to `SOFTRES_RULES` array

**Rule Levels & Tooltip Colors:**

- `info`: Gray badge, muted text in tooltip
- `highlight`: Blue badge, muted text in tooltip
- `warning`: Yellow badge, yellow-highlighted item names in tooltip
- `error`: Red badge, red-highlighted item names in tooltip

**Item Name Highlighting:**

- Wrap item names in backticks in rule descriptions
- Tooltip rendering automatically highlights them based on rule level

**Example Rules:**

- Restricted Naxx items requiring 50%+ attendance (error level)
- New/unmatched raiders (highlight level)
- Newer character reserving end-game items (warning level)

## Testing

Vitest is set up and runs in CI: `pnpm --filter temple-era-web test` (or
`pnpm test` from the root, which fans out to `apps/web`, `apps/bot` and
`packages/wcl`). Coverage is thin rather than absent — add to it rather than
treating the app as untested.

When adding tests:

- Vitest for unit tests, colocated in `__tests__/` beside the code under test
- Playwright for E2E, if and when an E2E layer is introduced — there is none today
- Focus on critical paths: authentication and scope resolution, raid creation,
  attendance calculation

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
