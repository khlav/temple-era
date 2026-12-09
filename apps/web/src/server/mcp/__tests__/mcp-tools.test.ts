import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SCOPE, expandScopes, type Scope } from "~/lib/scopes";

/*
 * TEMPLE-173: what an MCP connection can reach. Three layers, each tested here:
 *   1. a tool's declared scope is exactly its procedure's gate;
 *   2. /mcp lists and serves only the tools the connection's effective scopes allow;
 *   3. the procedure's own gate still refuses, whatever the tool layer did.
 */

vi.mock("~/server/oauth/oauth-service", () => ({ verifyAccessToken: vi.fn() }));
vi.mock("~/server/services/access-service", () => ({ resolveUserAccess: vi.fn() }));
// The same module-scope imports every createCaller test stubs (see achievement.test.ts): the
// gates under test run before any of these would be touched.
vi.mock("~/server/auth", () => ({ auth: vi.fn() }));
vi.mock("~/server/db", () => ({ db: {} }));
vi.mock("~/env", () => ({ env: {} }));
vi.mock("~/server/services/achievement-evaluate-publish", () => ({
  publishAchievementEvaluate: vi.fn(),
}));

const { verifyAccessToken } = await import("~/server/oauth/oauth-service");
const { resolveUserAccess } = await import("~/server/services/access-service");
const { MCP_TOOLS, toolsFor } = await import("~/server/mcp/tools");
const { mcpRouteHandler, createConnectionCaller } = await import("~/server/mcp/handler");

const SRC = join(__dirname, "../../..");

/** The scope a `router.procedure` is gated on, read from source like scope-matrix.test.ts does. */
function procedureGate(procedure: string): Scope | "protected" | undefined {
  const [routerKey, name] = procedure.split(".");
  const root = readFileSync(join(SRC, "server/api/root.ts"), "utf8");
  const ident = new RegExp(`^\\s+${routerKey}: (\\w+),`, "m").exec(root)?.[1];
  const file = new RegExp(`import \\{ ${ident} \\} from "~/server/api/routers/([\\w-]+)"`).exec(
    root,
  )?.[1];
  if (!file) return undefined;
  const source = readFileSync(join(SRC, `server/api/routers/${file}.ts`), "utf8");
  const m = new RegExp(
    `^ {2}${name}: (publicProcedure|protectedProcedure|scopedProcedure\\(SCOPE\\.([A-Z_]+)\\))`,
    "m",
  ).exec(source);
  if (!m) return undefined;
  if (m[1] === "publicProcedure") return SCOPE.PUBLIC_READ;
  if (m[1] === "protectedProcedure") return "protected";
  return (SCOPE as Record<string, Scope>)[m[2]!];
}

describe("MCP tool registry", () => {
  it.each(MCP_TOOLS.map((t) => [t.name, t] as const))(
    "%s needs exactly the scope its procedure is gated on",
    (_name, t) => {
      expect(procedureGate(t.procedure)).toBe(t.scope);
    },
  );

  it("marks a tool read-only exactly when its scope is a read level", () => {
    for (const t of MCP_TOOLS)
      expect([t.name, t.readOnly]).toEqual([t.name, t.scope.endsWith(":read")]);
  });

  it("lists by level: public only, read-only raid plans, and full edit", () => {
    const names = (scopes: Scope[]) => toolsFor(expandScopes(scopes)).map((t) => t.name);
    const publicOnly = names([SCOPE.PUBLIC_READ]);
    expect(publicOnly).toContain("search");
    expect(publicOnly).not.toContain("get_raid_plan");

    const planReader = names([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_READ]);
    expect(planReader).toContain("get_raid_plan");
    expect(planReader).not.toContain("refresh_raid_log");
    expect(planReader).not.toContain("set_character_family");

    const editor = names([SCOPE.PUBLIC_READ, SCOPE.RAIDLOG_EDIT, SCOPE.CHARACTER_EDIT]);
    expect(editor).toContain("refresh_raid_log");
    expect(editor).toContain("set_character_family");
  });
});

// ── /mcp over HTTP ────────────────────────────────────────────────────────────────────────────

const USER_ID = "00000000-0000-4000-8000-000000000001";
const RAID_MANAGER = expandScopes([
  SCOPE.PUBLIC_READ,
  SCOPE.RAIDLOG_EDIT,
  SCOPE.RAIDPLAN_EDIT,
  SCOPE.CHARACTER_EDIT,
  SCOPE.API_TOKEN_ACCESS,
]);

function connection(grant: Scope[]) {
  vi.mocked(verifyAccessToken).mockResolvedValue({
    userId: USER_ID,
    connectionId: "00000000-0000-4000-8000-000000000002",
    clientId: "tmcp_client_test",
    grant,
    expiresAt: new Date(Date.now() + 60_000),
    user: { name: "tester", image: null, characterId: null },
  });
}

function liveScopes(scopes: Scope[]) {
  vi.mocked(resolveUserAccess).mockResolvedValue({
    scopes,
    isRaidManager: false,
    isAdmin: false,
    isSuperadmin: false,
  } as Awaited<ReturnType<typeof resolveUserAccess>>);
}

async function rpc(method: string, params: unknown, token: string | null = "tmcp_at_test") {
  const response = await mcpRouteHandler(
    new Request("https://www.temple-era.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const text = await response.text();
  const json = text.startsWith("{")
    ? JSON.parse(text)
    : JSON.parse(
        text
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5))
          .at(-1) ?? "null",
      );
  return { status: response.status, headers: response.headers, json };
}

const listedNames = async () =>
  ((await rpc("tools/list", {})).json.result.tools as { name: string }[]).map((t) => t.name).sort();

describe("/mcp", () => {
  beforeEach(() => {
    vi.mocked(verifyAccessToken).mockReset();
    vi.mocked(resolveUserAccess).mockReset();
  });

  it("answers 401 with the resource metadata location when there is no token", async () => {
    const res = await rpc("tools/list", {}, null);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      "/.well-known/oauth-protected-resource/mcp",
    );
  });

  it("answers 401 for an unknown or revoked token", async () => {
    vi.mocked(verifyAccessToken).mockResolvedValue(null);
    expect((await rpc("tools/list", {})).status).toBe(401);
  });

  it("answers 401 once the user can no longer connect apps", async () => {
    connection([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_EDIT]);
    liveScopes(expandScopes([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_EDIT]));
    expect((await rpc("tools/list", {})).status).toBe(401);
  });

  it("lists only what the connection was allowed, even though the user could do more", async () => {
    connection([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_READ]);
    liveScopes(RAID_MANAGER);
    const expected = toolsFor(expandScopes([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_READ]))
      .map((t) => t.name)
      .sort();
    expect(await listedNames()).toEqual(expected);
    expect(expected).toContain("get_raid_plan");
    expect(expected).not.toContain("refresh_raid_log");
  });

  it("lists only what the user still has, even though the connection was allowed more", async () => {
    connection([SCOPE.PUBLIC_READ, SCOPE.RAIDLOG_EDIT, SCOPE.CHARACTER_EDIT]);
    liveScopes(expandScopes([SCOPE.PUBLIC_READ, SCOPE.CHARACTER_EDIT, SCOPE.API_TOKEN_ACCESS]));
    const names = await listedNames();
    expect(names).toContain("set_character_family");
    expect(names).not.toContain("refresh_raid_log");
  });

  it("refuses to call a tool the connection was not allowed", async () => {
    connection([SCOPE.PUBLIC_READ]);
    liveScopes(RAID_MANAGER);
    const res = await rpc("tools/call", {
      name: "refresh_raid_log",
      arguments: { raidLogId: "abcdefgh12345678" },
    });
    // Not registered for this connection, so the server has no such tool at all.
    expect(res.json.error?.message).toBe("Tool refresh_raid_log not found");
  });
});

describe("the procedure gate behind every tool", () => {
  it("refuses an edit to a connection caller holding only read", async () => {
    const caller = createConnectionCaller(
      { userId: USER_ID, connectionId: "c", user: { name: "t", image: null, characterId: null } },
      expandScopes([SCOPE.PUBLIC_READ, SCOPE.CHARACTER_READ]),
    );
    await expect(
      caller.character.updatePrimaryCharacter({ primaryCharacterId: 1, secondaryCharacterIds: [] }),
    ).rejects.toBeInstanceOf(TRPCError);
  });
});
