import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/env.js", () => ({ env: { TEMPLE_WEB_API_TOKEN: "test-token" } }));

let matchedUsers: { id: string; userName: string }[] = [];
vi.mock("~/server/db", () => {
  const chain = {
    select: () => chain,
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    limit: async () => matchedUsers,
  };
  return { db: chain };
});

const mockResolveUserAccess = vi.fn();
vi.mock("~/server/services/access-service", () => ({
  resolveUserAccess: (...args: unknown[]) => mockResolveUserAccess(...args),
}));

const { POST } = await import("../route");

function makeRequest(body: unknown, authorization = "Bearer test-token") {
  return new Request("http://localhost/api/discord/check-permissions", {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const DISCORD_ID = "123456789012345678";

describe("POST /api/discord/check-permissions", () => {
  beforeEach(() => {
    matchedUsers = [{ id: "u1", userName: "someone" }];
    mockResolveUserAccess.mockReset();
  });

  // TEMPLE-174: a bot build that predates the rename still checks raidlog:manage / softres:access,
  // so for one release each is sent beside its new name.
  it("sends the new scope names plus the legacy aliases the deployed bot may still check", async () => {
    mockResolveUserAccess.mockResolvedValue({
      scopes: ["raidlog:edit", "softres:read", "public:read", "raidlog:read"],
      isRaidManager: true,
      isAdmin: false,
      isSuperadmin: false,
    });
    const res = await POST(makeRequest({ discordUserId: DISCORD_ID }));
    const body = await res.json();
    expect(body.hasAccount).toBe(true);
    expect(body.scopes).toEqual([
      "raidlog:edit",
      "softres:read",
      "public:read",
      "raidlog:read",
      "raidlog:manage",
      "softres:access",
    ]);
  });

  it("adds no alias for a scope that was never renamed for the bot", async () => {
    mockResolveUserAccess.mockResolvedValue({
      scopes: ["public:read", "raidlog:read"],
      isRaidManager: false,
      isAdmin: false,
      isSuperadmin: false,
    });
    const body = await (await POST(makeRequest({ discordUserId: DISCORD_ID }))).json();
    expect(body.scopes).toEqual(["public:read", "raidlog:read"]);
  });

  it("answers hasAccount false with no scopes for an unlinked Discord user", async () => {
    matchedUsers = [];
    const body = await (await POST(makeRequest({ discordUserId: DISCORD_ID }))).json();
    expect(body).toEqual({ hasAccount: false, isRaidManager: false, scopes: [] });
  });
});
