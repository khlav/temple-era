# AGENTS.md — `apps/bot`

Guidance for coding agents working in the **Discord bot**.

> **Read the root `AGENTS.md` first.** It covers workspace layout, the shared toolchain,
> environment-variable rules, git/commit conventions, and the Templar constraint. This
> file covers only what is specific to `apps/bot`.

**Running commands**: examples below use bare `pnpm <script>`. From the repo root, prefix with a filter:

```bash
pnpm --filter temple-era-bot <script>    # or cd apps/bot first
```

## Project Overview

Temple Raids Discord Bot is a Discord bot that integrates with the Temple Ashkandi website to automatically create raid entries when raid managers post Warcraft Logs (WCL) links. It also supports bench management through thread interactions.

## Common Commands

### Development
```bash
# Install dependencies (run at the repo root — installs the whole workspace)
pnpm install

# Start development server with hot reload
pnpm dev

# Type checking only
pnpm typecheck
```

### Building and Running
```bash
# Build for production
pnpm build

# Start production build
pnpm start
```

### Code Quality

This app uses **oxlint + oxfmt**, configured by the root `.oxlintrc.json`. It was migrated off ESLint + Prettier during the monorepo migration — do not reintroduce them.

```bash
# Lint TypeScript files
pnpm lint

# Lint and auto-fix issues
pnpm lint:fix

# Check formatting
pnpm format

# Apply formatting
pnpm format:fix
```

## Architecture

### Core Flow

The bot operates through three main message handlers:

1. **Main Channel Handler** (`messageHandler.ts`):
   - Monitors the configured raid logs channel for WCL links
   - Validates user permissions via API call to Temple Ashkandi website
   - Extracts WCL report ID from URLs
   - Calls API to create raid entry
   - Creates Discord thread with raid name
   - Posts raid URL in the thread

2. **Thread Message Handler** (`threadMessageHandler.ts`):
   - Monitors messages in threads created by the bot
   - Detects "bench" keyword followed by character names
   - Extracts raid ID from thread messages (parses `/raids/123` URLs)
   - Calls API to update bench with character names
   - Provides feedback about matched/unmatched characters

3. **Message Update Handler** (`messageUpdateHandler.ts`):
   - Handles edited messages in the main channel
   - Re-processes WCL links if message is edited

### Key Components

- **Bot Initialization** (`bot.ts`): Sets up Discord client with aggressive cache limits to reduce memory usage. Configures event handlers and optional thread cleanup cron job.

- **Permission Checking** (`permissionChecker.ts`): Validates that users have a linked Discord account and hold the `raidlog:edit` scope, via the Temple Ashkandi API. For one release after TEMPLE-174 it also accepts the scope's legacy name (`raidlog:manage`), since the web app and the bot deploy separately (`LEGACY_SCOPE_ALIASES` in `@temple-era/contracts`). Exposes `canManageRaidLogs`, which reads the response's `scopes` (defaulting to `[]` if absent — a type-level guard only, since the web route always sends it). The older `isRaidManager` flag is broader than the gate the write routes actually enforce and is no longer read here; it still exists in the response for now — see `docs/followups/legacy-access-booleans-cleanup.md`.

- **WCL Detection** (**`@temple-era/wcl`**, not a local module): Extracts Warcraft Logs URLs and report IDs. This used to be `services/wclDetector.ts`; it moved to `packages/wcl` because `apps/web` had its own copy that had drifted — see that package's README for the divergences. Import it as a package (`from "@temple-era/wcl"`), and add tests there rather than here.

- **Bench Parser** (`benchParser.ts`): Parses character names from bench messages and extracts raid IDs from thread messages.

- **Thread Cleanup** (`threadCleanup.ts`): Optional cron job to delete bot-created threads older than configured days (disabled by default).

- **SoftRes Message Cleanup** (`softresMessageCleanup.ts`): Runs alongside Thread Cleanup, on the
  same cron/enabled/days config. Sweeps the monitored SR channels for bot-posted `SRs : ...`
  embed messages (both the auto-signup and manual `/sr` flows share that title prefix) and
  deletes any older than `threadCleanupDays`, except the single most recent one per channel —
  kept regardless of age, since that's always the current raid's post.

- **Weekly token block** (`tokenThreadSummary.ts`): the bot's Discord transport for the "SR Admin Tokens" block. What the block says — rendering, parsing, the one-line-per-raid merge, lockout weeks — is `@temple-era/softres-blocks`, shared with the web app's Templar create-SR endpoint, which edits the same message over REST. Change the format there, never here, or the two writers will stop understanding each other.

- **Token-thread prompt** (`tokenThreadPrompt.ts`, TEMPLE-131): when someone posts a softres.it admin
  link in the SoftRes Token thread, replies with an Add/Dismiss button (a picker if several Raid Helper
  events fit) that merges it into the weekly "SR Admin Tokens" block. The zone comes from softres.it and
  the raid night from `POST /api/discord/resolve-softres-event` — SoftRes has no date of its own, so no
  matching event means no prompt. Ephemeral messages only exist for interactions, so the prompt is a
  normal reply and the click is answered ephemerally. The token is re-read from the original message on
  click, never stored in a custom id.

- **Clean-up forward** (`cleanupSoftresForward.ts`, TEMPLE-169): a Naxx night that doesn't clear the
  instance is finished on a clean-up raid later that lockout week, signed up for in its own channel
  (`DISCORD_RAID_CLEANUP_CHANNEL_IDS`) and using the same SR. A Raid-Helper signup there does **not**
  call `ensure-softres`; the bot reads the week's Naxx raid id from the Token-thread block (the only
  place SRs are keyed by lockout week; the public post carries no date) and forwards its public
  `SRs : ...` post into the clean-up channel. If that post is gone it posts the public link fresh.
  Naxx only, by design (`CLEANUP_ZONE`).

- **Pending-log retry** (`pendingLogRetry.ts`): a Warcraft Logs link posted at the pull has no zone
  yet, so `create-raid` answers `logIncomplete` rather than creating anything. The handler opens the
  thread anyway, says there is no boss data, and retries the same call every 15 minutes for an hour,
  posting the raid link (and renaming the thread) on the first attempt that succeeds. The thread is
  named from the WCL report title until the raid exists. **The timer is in-process**: a bot restart
  inside that hour drops the retry and leaves the thread's "I'll check back" message with no
  follow-up. Accepted because the window is short and the bot has no durable store; move it to QStash
  on the web side if that stops being good enough.

- **Raid creation call** (`raidCreation.ts`): the one `POST /api/discord/create-raid` call, parsed into
  `created` / `incomplete` / `failed`. Both the message handler and the retry loop go through it — don't
  inline a second copy of that fetch.

- **Message Deduplication** (`messageDeduplication.ts`): Prevents duplicate processing of messages. **Not an LRU cache**, despite how it reads — it is a `Map` of id → timestamp with a periodic sweep, so entries expire on a TTL and there is no size cap or eviction by access order. Memory is bounded by arrival rate × TTL window, not by a fixed capacity.

### API Integration

The web app that owns these endpoints lives in this monorepo at `apps/web` (handlers in `apps/web/src/app/api/discord/`). Changes to either side of this contract should land in the same PR.

The bot communicates with four Temple Ashkandi API endpoints:

1. `POST /api/discord/check-permissions` - Verifies the user holds `raidlog:edit`
2. `POST /api/discord/create-raid` - Creates raid entry from WCL link
3. `POST /api/discord/update-raid` - Replaces the WCL report behind an edited message
4. `POST /api/discord/update-bench` - Updates raid bench with character names

All API calls require Bearer token authentication via `TEMPLE_WEB_API_TOKEN`.

Request bodies are typed and responses are parsed with **`@temple-era/contracts`**
(`packages/contracts`) rather than being read off an untyped `await response.json()`. That
package is compiled — the bot resolves it from `dist/`, so `pnpm --filter "./apps/bot..." build`
(note the `...`) is what builds it first. A handler that receives a body the schema does not
describe logs and bails rather than acting on `undefined`.

### Memory Optimization

The bot uses aggressive cache limits via `Options.cacheWithLimits()` to minimize memory usage:
- Message cache: disabled (size 0)
- Thread cache: disabled (size 0)
- User cache: limited to 20 users
- Other managers: disabled

Fetches use `cache: false` option to prevent adding items to Discord.js cache.

## Environment Configuration

Required variables (`src/config/env.ts` exits at startup if any is missing):
- `DISCORD_BOT_TOKEN` - Discord bot token
- `TEMPLE_WEB_API_TOKEN` - API authentication token (shared with the web app and Templar)
- `API_BASE_URL` - Temple Ashkandi website base URL; must equal the web app's `NEXT_PUBLIC_APP_URL`
- `DISCORD_RAID_LOGS_CHANNEL_ID` - Channel ID to monitor for Warcraft Logs links
- `DISCORD_RAID_SR_CHANNEL_IDS` - Comma-separated Raid-Helper signup channels (an empty list also fails)
- `DISCORD_RAID_HELPER_BOT_ID` - Raid-Helper's own user ID
- `DISCORD_SOFTRES_TOKEN_THREAD_ID` - The SoftRes Token thread the weekly admin-token block lives in
- `DISCORD_SERVER_ID` - The guild, for `/sr` registration and the zone emoji

The bot's whole environment lives in the Northflank **secret group** and is synced from Doppler
(`prd`) by `.github/workflows/sync-bot-secrets.yml` on each bot deploy — the container itself
has no Doppler dependency. To add a required variable: set it in Doppler, add it to
`REQUIRED_KEYS` (and its `secrets.<NAME>` line) in that workflow, and read it in `env.ts`.
`src/config/__tests__/northflank-sync.test.ts` fails if `env.ts` requires a variable the
workflow doesn't manage, because a missing one otherwise shows up as a startup crash after
deploy, not a build error. The workflow only writes when a value differs (a write redeploys the
bot), refuses a local/non-https `API_BASE_URL`, and carries over any group keys it doesn't
manage. (Do not confuse this with `apps/web`'s env: the web app reads its own set from Vercel,
e.g. `DISCORD_SOFTRES_TOKEN_THREAD_ID` is separately needed there for Templar's create-SR
endpoint.)

Optional variables:
- `LOG_LEVEL` - Logging level (default: `info`)
- `DISCORD_RAID_CLEANUP_CHANNEL_IDS` - Comma-separated Raid-Helper clean-up raid channels (empty turns the feature off; see "Clean-up forward" above)
- `DISCORD_LOG_THREAD_CLEANUP_ENABLED` - Enable thread cleanup (default: `false`)
- `DISCORD_LOG_THREAD_CLEANUP_DAYS` - Days before thread deletion (default: `3`)
- `DISCORD_LOG_THREAD_CLEANUP_CRON` - Cron schedule for cleanup (default: `0 1 * * *`)

Secrets live in Doppler (project `temple-era`, shared with the web app). One-time setup:

```bash
doppler login && cd apps/bot && doppler setup --no-interactive
```

Local development uses Doppler, same as `apps/web` — there is no `.env` here.
`pnpm dev` runs under `doppler run`; `pnpm dev:env` is an escape hatch that reads
whatever is already in the environment.

Northflank's lack of a Doppler integration is a **production** constraint only,
and does not affect local development. In production, `DISCORD_BOT_TOKEN` and
`TEMPLE_WEB_API_TOKEN` come from a Northflank **secret group**, not the service's
runtime environment;
`.github/workflows/sync-bot-secrets.yml` pushes them from Doppler on deploy.

That workflow compares before writing and skips when nothing changed, because a
write redeploys the service and drops the gateway connection — and unlike Vercel
there is no previous-deployment fallback.

## Code Organization

See `src/` for the directory layout — `handlers/` (message handlers), `services/`
(permission checking, bench parsing, thread cleanup), `utils/` (deduplication),
`config/` (env, logger).

## Important Patterns

### ES Modules
This project uses ES modules (`"type": "module"` in package.json). All imports must use `.js` extensions even for TypeScript files:
```typescript
import { config } from "./config/env.js";  // Correct
import { config } from "./config/env";     // Wrong
```

### Error Handling
- All Discord API calls and external API calls are wrapped in try-catch
- Errors are logged with structured context using the pino logger
- User-facing error messages never expose internal details
- API failures are logged but don't crash the bot

### Logging
Use the pino logger from `config/logger.ts`, matching `apps/web`. **The context object comes
first** — this is the opposite of the Winston order used before Phase 7, and passing it second
silently discards it rather than failing:

```typescript
logger.info({ context: "data" }, "message");     // correct
logger.info("message", { context: "data" });     // context is DROPPED
```

```typescript
logger.warn({ userId: "123" }, "warning");
logger.error({ err: error }, "error occurred");  // `err` gets pino's Error serializer
logger.debug("debug info");                      // message-only calls are unchanged
```

Output is line-delimited JSON with ISO timestamps, written synchronously. Operators read it
raw in the Northflank log view — `docs/phase-5-bot-cutover.md` uses the startup lines as the
healthy-deploy signal — so there is no pretty-printer in the runtime path. For a readable
local stream, pipe it: `pnpm dev | npx pino-pretty`.

Uncaught exceptions and unhandled rejections are logged at `fatal` and then exit the process,
which is what Winston's `handleExceptions` / `handleRejections` did. Northflank restarts the
container; a bot left alive after an uncaught exception holds a gateway connection it may no
longer be servicing.

### Message Deduplication
Always check the deduplicator before processing messages:
```typescript
const deduplicator = new MessageDeduplicator();

if (deduplicator.has(message.id)) {
  logger.debug(`Message ${message.id} already processed, skipping`);
  return;
}
deduplicator.add(message.id);
```

## Discord.js v14 Patterns

- Use `GatewayIntentBits` for intent configuration
- Use `Events` enum for event names
- Check `message.channel.isThread()` to distinguish threads from channels
- Use `message.channel.parentId` to get parent channel of threads
- Thread auto-archive duration must be valid Discord enum: 60, 1440, 4320, 10080

## Git Workflow

Branch naming, commit format, the `/ship` process, and the `user-facing` label are workspace-wide — see the root `AGENTS.md` and `.cursorrules`.

Two things specific to this app:

- **Scope commits with a `bot/` prefix** so a reader can tell which app changed: `fix(bot/handler): resolve message parsing issue`.
- **`apps/bot/**`-only changes are rarely `user-facing`** — the bot has no UI. Apply that label only when guild members will notice a behaviour change in Discord.

## Testing Approach

While there is no formal test suite, changes should be tested locally:

1. Set up `.env` with test Discord server credentials
2. Run `pnpm dev` to start development server
3. Test message handling, thread creation, and bench updates
4. Verify logging output for errors
5. Check memory usage doesn't grow unbounded
