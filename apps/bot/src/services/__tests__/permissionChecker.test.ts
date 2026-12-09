import { afterEach, describe, expect, it, vi } from "vitest";
import { checkUserPermissions } from "../permissionChecker.js";

vi.mock("../../config/env.js", () => ({
  config: { apiBaseUrl: "https://example.test", templeWebApiToken: "token" },
}));
vi.mock("../../config/logger.js", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

function respondWith(scopes: string[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ hasAccount: true, isRaidManager: true, scopes })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// TEMPLE-174 renamed raidlog:manage → raidlog:edit and softres:access → softres:read. The web app
// and the bot deploy separately, so for one release the bot must accept either name.
describe("checkUserPermissions", () => {
  it("grants raid-log and SoftRes access on the new scope names", async () => {
    respondWith(["public:read", "raidlog:edit", "raidlog:read", "softres:read"]);
    const result = await checkUserPermissions("123456789012345678");
    expect(result).toMatchObject({
      success: true,
      canManageRaidLogs: true,
      canAccessSoftres: true,
    });
  });

  it("still grants them on the legacy names, from a web build that predates TEMPLE-174", async () => {
    respondWith(["raidlog:manage", "softres:access"]);
    const result = await checkUserPermissions("123456789012345678");
    expect(result).toMatchObject({
      success: true,
      canManageRaidLogs: true,
      canAccessSoftres: true,
    });
  });

  it("does not treat raid-log read access as permission to create raids", async () => {
    respondWith(["public:read", "raidlog:read"]);
    const result = await checkUserPermissions("123456789012345678");
    expect(result).toMatchObject({
      success: true,
      canManageRaidLogs: false,
      canAccessSoftres: false,
    });
  });
});
