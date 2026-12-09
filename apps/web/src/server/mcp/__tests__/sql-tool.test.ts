import { afterEach, describe, expect, it, vi } from "vitest";

const env: { DATABASE_REPORTS_URL?: string } = {};
vi.mock("~/env", () => ({ env }));

const { canQuerySql } = await import("~/server/mcp/sql-tool");
const { SCOPE, expandScopes } = await import("~/lib/scopes");

describe("canQuerySql", () => {
  afterEach(() => delete env.DATABASE_REPORTS_URL);

  const SQL = expandScopes([SCOPE.PUBLIC_READ, SCOPE.SQL_READ]);

  it("needs the reporting connection to be configured", () => {
    expect(canQuerySql(SQL)).toBe(false);
    env.DATABASE_REPORTS_URL = "postgres://mcp_reports:x@localhost/db";
    expect(canQuerySql(SQL)).toBe(true);
  });

  it("needs sql:read itself, not the scopes of the data it can reach", () => {
    env.DATABASE_REPORTS_URL = "postgres://mcp_reports:x@localhost/db";
    const everythingElse = expandScopes([
      SCOPE.RAIDLOG_EDIT,
      SCOPE.RAIDPLAN_EDIT,
      SCOPE.ACHIEVEMENT_EDIT,
      SCOPE.USERPERMISSIONS_EDIT,
    ]);
    expect(canQuerySql(everythingElse)).toBe(false);
  });
});
