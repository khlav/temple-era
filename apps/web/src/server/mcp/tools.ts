import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { SCOPE, SCOPE_RESOURCES, can, type Scope } from "~/lib/scopes";
import type { OfferedLevels, ResourceLevel } from "~/lib/mcp-scopes";
import type { createCaller } from "~/server/api/root";
import {
  QUERY_SQL_DESCRIPTION,
  SQL_TOOL_SCOPE,
  canQuerySql,
  runReadOnlySql,
  sqlToolConfigured,
} from "~/server/mcp/sql-tool";

/*
 * The MCP server's tools (TEMPLE-173). Each one is a thin wrapper over an existing tRPC procedure,
 * called with a session that holds only the connection's effective scopes, so the procedure's own
 * scope gate still decides. `scope` is what the tool needs to be listed at all; mcp-tools.test.ts
 * checks it against the gate of `procedure`, so a tool can neither be listed to a connection its
 * procedure would refuse nor hidden from one it would serve.
 */

type Caller = ReturnType<typeof createCaller>;

export type McpTool = {
  name: string;
  title: string;
  description: string;
  /** The scope a connection needs for the tool to be listed and callable. */
  scope: Scope;
  /** The tRPC procedure it calls, as `router.procedure`. */
  procedure: string;
  readOnly: boolean;
  input: z.ZodObject;
  run: (caller: Caller, args: never) => Promise<unknown>;
};

const tool = <I extends z.ZodObject>(
  def: Omit<McpTool, "input" | "run"> & {
    input: I;
    run: (caller: Caller, args: z.infer<I>) => Promise<unknown>;
  },
): McpTool => def as unknown as McpTool;

const RAID_LIST_LIMIT_MAX = 100;

export const MCP_TOOLS: readonly McpTool[] = [
  // ── public:read ────────────────────────────────────────────────────────────────────────────
  tool({
    name: "search",
    title: "Search",
    description:
      "Find characters and raids by name (accents and case ignored). Start here to turn a name into the characterId or raidId other tools need.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "search.global",
    readOnly: true,
    input: z.object({ query: z.string().min(1).describe("Text to search for") }),
    run: (caller, { query }) => caller.search.global({ query }),
  }),
  tool({
    name: "get_character",
    title: "Get character",
    description:
      "A character's details: server, class, and its family. A family is one primary (main) character and its secondaries (alts); attendance and achievements belong to the primary.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "character.getCharacterById",
    readOnly: true,
    input: z.object({ characterId: z.number().int().describe("Warcraft Logs character id") }),
    run: (caller, { characterId }) => caller.character.getCharacterById(characterId),
  }),
  tool({
    name: "get_character_attendance",
    title: "Get character attendance",
    description:
      "A primary character's raid attendance over the last 6 completed lockout weeks (Tuesday reset), counting the whole family, as used for loot eligibility. Pass the primary's id: for an alt, look up its primary with get_character first.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "character.getPrimaryRaidAttendanceL6LockoutWk",
    readOnly: true,
    input: z.object({ characterId: z.number().int().describe("Primary character id") }),
    run: (caller, { characterId }) =>
      caller.character.getPrimaryRaidAttendanceL6LockoutWk({ characterId }),
  }),
  tool({
    name: "list_raids",
    title: "List raids",
    description:
      "Recent raids, newest first, each with its raidId (for get_raid) and Warcraft Logs report codes (for refresh_raid_log).",
    scope: SCOPE.PUBLIC_READ,
    procedure: "raid.getRaids",
    readOnly: true,
    input: z.object({
      limit: z.number().int().min(1).max(RAID_LIST_LIMIT_MAX).default(25).describe("How many"),
    }),
    run: (caller, { limit }) => caller.raid.getRaids({ limit }),
  }),
  tool({
    name: "get_raid",
    title: "Get raid",
    description: "One raid: zone, date, attendance weight, logs and attendees.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "raid.getRaidById",
    readOnly: true,
    input: z.object({ raidId: z.number().int() }),
    run: (caller, { raidId }) => caller.raid.getRaidById(raidId),
  }),
  tool({
    name: "list_scheduled_raids",
    title: "List scheduled raids",
    description: "Upcoming raids posted in Raid Helper.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "raidHelper.getScheduledEvents",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.raidHelper.getScheduledEvents({ allowableHoursPastStart: 0 }),
  }),
  tool({
    name: "list_world_buff_assignments",
    title: "List world-buff assignments",
    description: "Scheduled world-buff turn-ins that have not happened yet.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "worldBuff.listActiveAssignments",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.worldBuff.listActiveAssignments(),
  }),

  // ── resource reads ─────────────────────────────────────────────────────────────────────────
  tool({
    name: "list_raid_plans",
    title: "List raid plans",
    description: "Recent raid plans, including private ones, with the planId for get_raid_plan.",
    scope: SCOPE.RAIDPLAN_READ,
    procedure: "raidPlan.getPastPlans",
    readOnly: true,
    input: z.object({ limit: z.number().int().min(1).max(50).default(20) }),
    run: (caller, { limit }) => caller.raidPlan.getPastPlans({ currentEventIds: [], limit }),
  }),
  tool({
    name: "get_raid_plan",
    title: "Get raid plan",
    description: "A raid plan's roster, encounters, groups and assignments.",
    scope: SCOPE.RAIDPLAN_READ,
    procedure: "raidPlan.getById",
    readOnly: true,
    input: z.object({ planId: z.string().describe("Raid plan id") }),
    run: (caller, { planId }) => caller.raidPlan.getById({ planId }),
  }),
  tool({
    name: "list_past_world_buff_assignments",
    title: "List past world-buff assignments",
    description: "World-buff turn-ins that already happened.",
    scope: SCOPE.WORLDBUFF_READ,
    procedure: "worldBuff.listPastAssignments",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.worldBuff.listPastAssignments(),
  }),
  tool({
    name: "list_achievements",
    title: "List achievements",
    description: "Every achievement definition, including hidden and custom ones.",
    scope: SCOPE.ACHIEVEMENT_READ,
    procedure: "achievement.listAchievements",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.achievement.listAchievements(),
  }),
  tool({
    name: "list_roles",
    title: "List roles",
    description:
      "The site's permission roles and the scopes each grants (None/Read/Edit per area), including the system roles.",
    scope: SCOPE.USERPERMISSIONS_READ,
    procedure: "user.listRoles",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.user.listRoles(),
  }),

  // ── edits ──────────────────────────────────────────────────────────────────────────────────
  tool({
    name: "refresh_raid_log",
    title: "Refresh raid log",
    description:
      "Re-import a Warcraft Logs report into Temple, updating its attendees and so everyone's attendance. Use after a log was re-uploaded or extended. Changes live data: confirm with the user first.",
    scope: SCOPE.RAIDLOG_EDIT,
    procedure: "raidLog.refreshRaidLogByRaidLogId",
    readOnly: false,
    input: z.object({ raidLogId: z.string().describe("Warcraft Logs report code") }),
    run: (caller, { raidLogId }) => caller.raidLog.refreshRaidLogByRaidLogId(raidLogId),
  }),
  tool({
    name: "set_character_family",
    title: "Set character family",
    description:
      "Make a character the primary of a family and set its secondaries (alts). Replaces the existing secondaries, so include any you want to keep (read them with get_character first). Changes live data: confirm with the user first.",
    scope: SCOPE.CHARACTER_EDIT,
    procedure: "character.updatePrimaryCharacter",
    readOnly: false,
    input: z.object({
      primaryCharacterId: z.number().int(),
      secondaryCharacterIds: z.array(z.number().int()),
    }),
    run: (caller, args) => caller.character.updatePrimaryCharacter(args),
  }),
];

/** What an agent is told when it connects (the MCP initialize response's `instructions`). */
export const MCP_INSTRUCTIONS = [
  "Temple is a Horde guild in World of Warcraft Classic (Ashkandi). These tools read and manage its",
  "data on temple-era.com: raids, attendance, characters, raid plans, world buffs, achievements.",
  "",
  "- Ids come from search (characters, raids), list_raids, list_raid_plans and list_scheduled_raids.",
  "  Look a name up with search rather than guessing an id.",
  "- Characters form families: one primary (main) and its secondaries (alts). Attendance and",
  "  achievements belong to the primary.",
  "- Attendance counts the last 6 completed lockout weeks, resetting Tuesdays.",
  "- You only see the tools this connection was allowed. If a needed tool is missing, the user can",
  "  reconnect and grant more on temple-era.com, up to what their own role allows.",
  "- Tools marked destructive change live guild data. Confirm with the user before calling one.",
  "- If offered, query_sql answers reporting questions the other tools cannot, read-only. Prefer the",
  "  dedicated tools when one fits.",
].join("\n");

/**
 * Per resource, the highest level any tool needs. The consent page offers nothing above it, so a
 * user never grants an Edit that no tool could use.
 */
export const MCP_OFFERED_LEVELS: OfferedLevels = Object.fromEntries(
  SCOPE_RESOURCES.map((r) => {
    // Tool gates compared exactly: this asks which gates exist, not what anyone holds. query_sql
    // is not in MCP_TOOLS, so its gate counts when this environment has it set up.
    const used = (gate: Scope | undefined) =>
      MCP_TOOLS.some((t) => t.scope === gate) || (gate === SQL_TOOL_SCOPE && sqlToolConfigured());
    const level: ResourceLevel = r.edit && used(r.edit) ? "edit" : used(r.read) ? "read" : "none";
    return [r.key, level];
  }),
);

/** The tools a connection holding these scopes may see and call. */
export function toolsFor(scopes: readonly Scope[]): McpTool[] {
  return MCP_TOOLS.filter((t) => can(scopes, t.scope));
}

const MAX_RESULT_CHARS = 200_000;

function asText(result: unknown): string {
  const text = JSON.stringify(result, null, 1) ?? "null";
  return text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n… (truncated: result was ${text.length} characters)`
    : text;
}

export type ToolCallRecord = {
  tool: string;
  arguments: unknown;
  ok: boolean;
  error: string | null;
  durationMs: number;
};

/** Registers on `server` only the tools these scopes allow; `audit` hears about every call. */
export function registerMcpTools(
  server: McpServer,
  scopes: readonly Scope[],
  caller: Caller,
  audit: (record: ToolCallRecord) => Promise<void> = async () => {},
) {
  // Every call, whatever the tool, is timed, audited, and turned into an MCP result.
  const audited =
    (name: string, run: (args: never) => Promise<unknown>) => async (args: unknown) => {
      const started = Date.now();
      try {
        const result = await run(args as never);
        await audit({
          tool: name,
          arguments: args,
          ok: true,
          error: null,
          durationMs: Date.now() - started,
        });
        return { content: [{ type: "text" as const, text: asText(result) }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Tool failed";
        await audit({
          tool: name,
          arguments: args,
          ok: false,
          error: message,
          durationMs: Date.now() - started,
        });
        return { content: [{ type: "text" as const, text: message }], isError: true };
      }
    };

  for (const t of toolsFor(scopes)) {
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: t.description,
        inputSchema: t.input,
        annotations: {
          readOnlyHint: t.readOnly,
          destructiveHint: !t.readOnly,
          openWorldHint: false,
        },
      },
      audited(t.name, (args) => t.run(caller, args)),
    );
  }

  // Not a tRPC procedure: the database role is the gate (sql-tool.ts).
  if (canQuerySql(scopes)) {
    server.registerTool(
      "query_sql",
      {
        title: "Query reporting tables (SQL)",
        description: QUERY_SQL_DESCRIPTION,
        inputSchema: z.object({ sql: z.string().min(1).describe("One SELECT statement") }),
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      },
      audited("query_sql", ({ sql }: { sql: string }) => runReadOnlySql(sql)),
    );
  }
}
