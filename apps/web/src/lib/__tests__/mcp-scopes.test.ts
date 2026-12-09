import { describe, expect, it } from "vitest";
import { SCOPE, can, expandScopes } from "~/lib/scopes";
import {
  capConnectionGrant,
  effectiveConnectionScopes,
  grantableResources,
  initialLevels,
  parseScopeParam,
  scopesForLevels,
} from "~/lib/mcp-scopes";

// A Raid Manager's live scopes, as resolveUserAccess builds them.
const RAID_MANAGER = expandScopes([
  SCOPE.PUBLIC_READ,
  SCOPE.RAIDLOG_EDIT,
  SCOPE.RAIDPLAN_EDIT,
  SCOPE.CHARACTER_EDIT,
  SCOPE.SOFTRES_READ,
  SCOPE.TEMPLAR_ACCESS,
  SCOPE.API_TOKEN_ACCESS,
]);

describe("capConnectionGrant", () => {
  it("always includes public:read", () => {
    expect(capConnectionGrant([], RAID_MANAGER)).toEqual([SCOPE.PUBLIC_READ]);
  });

  it("never grants above the user's own level", () => {
    const grant = capConnectionGrant(
      [SCOPE.USERPERMISSIONS_EDIT, SCOPE.WORLDBUFF_READ, SCOPE.RAIDPLAN_EDIT],
      RAID_MANAGER,
    );
    expect(grant).toEqual([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_EDIT]);
  });

  it("never grants a capability gate", () => {
    expect(
      capConnectionGrant([SCOPE.TEMPLAR_ACCESS, SCOPE.API_TOKEN_ACCESS], RAID_MANAGER),
    ).toEqual([SCOPE.PUBLIC_READ]);
  });

  it("stores edit without its implied read", () => {
    expect(capConnectionGrant([SCOPE.RAIDLOG_EDIT, SCOPE.RAIDLOG_READ], RAID_MANAGER)).toEqual([
      SCOPE.PUBLIC_READ,
      SCOPE.RAIDLOG_EDIT,
    ]);
  });
});

describe("effectiveConnectionScopes", () => {
  it("is the grant, expanded, within the user's live scopes", () => {
    const scopes = effectiveConnectionScopes(
      [SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_EDIT],
      RAID_MANAGER,
    );
    expect(can(scopes, SCOPE.RAIDPLAN_EDIT)).toBe(true);
    expect(can(scopes, SCOPE.RAIDPLAN_READ)).toBe(true);
    expect(can(scopes, SCOPE.RAIDLOG_READ)).toBe(false);
  });

  it("a read-only grant cannot edit even when the user can", () => {
    const scopes = effectiveConnectionScopes(
      [SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_READ],
      RAID_MANAGER,
    );
    expect(can(scopes, SCOPE.RAIDPLAN_READ)).toBe(true);
    expect(can(scopes, SCOPE.RAIDPLAN_EDIT)).toBe(false);
  });

  it("narrows at once when the user loses a role", () => {
    const demoted = expandScopes([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_READ, SCOPE.API_TOKEN_ACCESS]);
    const scopes = effectiveConnectionScopes([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_EDIT], demoted);
    expect(can(scopes, SCOPE.RAIDPLAN_READ)).toBe(true);
    expect(can(scopes, SCOPE.RAIDPLAN_EDIT)).toBe(false);
  });

  it("never carries a capability gate, even one the user holds", () => {
    const scopes = effectiveConnectionScopes(
      [SCOPE.PUBLIC_READ, SCOPE.API_TOKEN_ACCESS, SCOPE.TEMPLAR_ACCESS],
      RAID_MANAGER,
    );
    expect(scopes).toEqual([SCOPE.PUBLIC_READ]);
  });

  it("keeps public:read whatever the grant", () => {
    expect(effectiveConnectionScopes([], RAID_MANAGER)).toEqual([SCOPE.PUBLIC_READ]);
  });
});

describe("consent levels", () => {
  it("offers only resources the user holds, at their highest level", () => {
    const offered = Object.fromEntries(
      grantableResources(RAID_MANAGER).map(({ resource, max }) => [resource.key, max]),
    );
    expect(offered).toEqual({
      raidlog: "edit",
      raidplan: "edit",
      character: "edit",
      softres: "read",
    });
  });

  it("starts at read for everything when the client asked for nothing", () => {
    expect(initialLevels([], RAID_MANAGER)).toEqual({
      raidlog: "read",
      raidplan: "read",
      character: "read",
      softres: "read",
    });
  });

  it("starts at what the client asked for, capped at the user", () => {
    const levels = initialLevels(
      parseScopeParam("public:read raidplan:edit worldbuff:edit nonsense:scope"),
      RAID_MANAGER,
    );
    expect(levels).toEqual({
      raidlog: "none",
      raidplan: "edit",
      character: "none",
      softres: "none",
    });
  });

  it("turns levels back into scopes", () => {
    expect(scopesForLevels({ raidplan: "edit", raidlog: "read", character: "none" })).toEqual([
      SCOPE.RAIDLOG_READ,
      SCOPE.RAIDPLAN_EDIT,
    ]);
  });

  it("a level posted above the user's is capped when stored", () => {
    // What the server does with a tampered consent form.
    const posted = scopesForLevels({ userpermissions: "edit", raidplan: "read" });
    expect(capConnectionGrant(posted, RAID_MANAGER)).toEqual([
      SCOPE.PUBLIC_READ,
      SCOPE.RAIDPLAN_READ,
    ]);
  });
});

describe("opt-in areas", () => {
  const ADMIN = expandScopes([SCOPE.PUBLIC_READ, SCOPE.USERPERMISSIONS_EDIT, SCOPE.SQL_READ]);

  it("are not pre-selected when the app names no scopes", () => {
    const levels = initialLevels([], ADMIN);
    expect(levels.sql).toBe("none");
    expect(levels.userpermissions).toBe("none");
  });

  it("are pre-selected when the app asks for them", () => {
    const levels = initialLevels([SCOPE.SQL_READ, SCOPE.USERPERMISSIONS_READ], ADMIN);
    expect(levels.sql).toBe("read");
    expect(levels.userpermissions).toBe("read");
  });
});

describe("offered levels (what the tools actually use)", () => {
  const OFFERED = { raidlog: "edit", raidplan: "read", worldbuff: "read" } as const;

  it("never offers more than a tool uses, nor an area no tool touches", () => {
    const offered = grantableResources(RAID_MANAGER, OFFERED).map(({ resource, max }) => [
      resource.key,
      max,
    ]);
    expect(offered).toContainEqual(["raidlog", "edit"]);
    expect(offered).toContainEqual(["raidplan", "read"]);
    expect(offered.map(([key]) => key)).not.toContain("character");
  });

  it("caps a posted grant the same way", () => {
    const grant = capConnectionGrant(
      [SCOPE.RAIDLOG_EDIT, SCOPE.RAIDPLAN_EDIT, SCOPE.CHARACTER_READ],
      RAID_MANAGER,
      OFFERED,
    );
    expect(grant).toContain(SCOPE.RAIDLOG_EDIT);
    expect(grant).not.toContain(SCOPE.RAIDPLAN_EDIT);
    expect(grant).not.toContain(SCOPE.CHARACTER_READ);
  });
});
