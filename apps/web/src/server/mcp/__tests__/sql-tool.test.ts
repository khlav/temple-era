import { afterEach, describe, expect, it, vi } from "vitest";

const env: { DATABASE_REPORTS_URL?: string } = {};
vi.mock("~/env", () => ({ env }));

const { canQuerySql } = await import("~/server/mcp/sql-tool");
const { SCOPE, expandScopes } = await import("~/lib/scopes");

describe("canQuerySql", () => {
  afterEach(() => delete env.DATABASE_REPORTS_URL);

  const BOTH = expandScopes([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_READ, SCOPE.ACHIEVEMENT_READ]);

  it("needs the reporting connection to be configured", () => {
    expect(canQuerySql(BOTH)).toBe(false);
    env.DATABASE_REPORTS_URL = "postgres://mcp_reports:x@localhost/db";
    expect(canQuerySql(BOTH)).toBe(true);
  });

  it("needs read on everything the reporting role can see beyond public data", () => {
    env.DATABASE_REPORTS_URL = "postgres://mcp_reports:x@localhost/db";
    // Private raid plans and hidden achievements are both on the role's allow-list.
    expect(canQuerySql(expandScopes([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_EDIT]))).toBe(false);
    expect(canQuerySql(expandScopes([SCOPE.PUBLIC_READ, SCOPE.ACHIEVEMENT_READ]))).toBe(false);
    expect(canQuerySql(expandScopes([SCOPE.RAIDPLAN_EDIT, SCOPE.ACHIEVEMENT_EDIT]))).toBe(true);
  });
});
