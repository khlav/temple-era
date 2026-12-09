import postgres from "postgres";
import { env } from "~/env";
import { SCOPE, can, type Scope } from "~/lib/scopes";

/*
 * The MCP query_sql tool (TEMPLE-173): ad hoc read-only SQL for reporting questions the other tools
 * do not answer.
 *
 * What a query can see is decided by the database, not by this file: it runs as the mcp_reports
 * login role (drizzle/0012), whose only privilege is membership in reports_readonly, the explicit
 * SELECT allow-list Templar's SQL access uses. No auth_*, access-control or oauth_* table is on it.
 * This file adds belts to those braces: a READ ONLY transaction, one statement only (the extended
 * protocol refuses several), a statement timeout, and a row cap.
 */

/**
 * Its own scope, not derived from others: ad hoc SQL can join and export whole tables at once, and
 * it reaches whatever reports_readonly is granted (today private raid plans and hidden achievements
 * among them), so who gets it is its own decision. No role holds it by default.
 */
export const SQL_TOOL_SCOPE: Scope = SCOPE.SQL_READ;

export const SQL_ROW_LIMIT = 200;
const SQL_TIMEOUT = "10s";
const MAX_QUERY_CHARS = 10_000;

/** Whether query_sql is set up in this environment (DATABASE_REPORTS_URL). */
export const sqlToolConfigured = () => !!env.DATABASE_REPORTS_URL;

/** Whether this connection is offered query_sql: it is configured, and holds sql:read. */
export function canQuerySql(scopes: readonly Scope[]): boolean {
  return sqlToolConfigured() && can(scopes, SQL_TOOL_SCOPE);
}

let client: postgres.Sql | undefined;
function reportsClient() {
  client ??= postgres(env.DATABASE_REPORTS_URL!, {
    max: 2,
    idle_timeout: 60,
    // Transaction-mode pooler friendly, and see db/index.ts on fetch_types.
    prepare: false,
    fetch_types: false,
    connection: { application_name: "temple-mcp-query-sql" },
  });
  return client;
}

export type SqlResult = {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
};

export async function runReadOnlySql(query: string): Promise<SqlResult> {
  if (query.length > MAX_QUERY_CHARS) {
    throw new Error(`Query is longer than ${MAX_QUERY_CHARS} characters.`);
  }
  const result = await reportsClient().begin("read only", async (tx) => {
    // Connections are pooled, and a SELECT can change session settings that outlive its
    // transaction (set_config(..., false)). Start each call from the role's own defaults.
    await tx.unsafe("reset all");
    // A SELECT, not SET: it takes the snapshot, after which the transaction can no longer be
    // switched to READ WRITE.
    await tx`select set_config('statement_timeout', ${SQL_TIMEOUT}, true)`;
    const rows: Record<string, unknown>[] = [];
    // A cursor stops Postgres after the cap instead of shipping every row.
    for await (const batch of tx.unsafe(query).cursor(SQL_ROW_LIMIT + 1)) {
      rows.push(...(batch as Record<string, unknown>[]));
      break;
    }
    return rows;
  });
  const truncated = result.length > SQL_ROW_LIMIT;
  const rows = result.slice(0, SQL_ROW_LIMIT);
  return {
    columns: Object.keys(rows[0] ?? {}),
    rows,
    rowCount: rows.length,
    truncated,
  };
}

export const QUERY_SQL_DESCRIPTION =
  "Run one read-only PostgreSQL SELECT against Temple's reporting tables, for questions the other " +
  `tools do not answer. At most ${SQL_ROW_LIMIT} rows; ${SQL_TIMEOUT} timeout. Only an allow-list ` +
  "of tables is readable (raids, raid logs, attendance, characters, recipes, raid plans, " +
  "achievements, and the views schema, e.g. views.primary_raid_attendance_l6lockoutwk); anything " +
  "else answers 'permission denied'. List what you can read with: select table_schema, " +
  "table_name, column_name, data_type from information_schema.columns where table_schema in " +
  "('public','views') order by 1,2.";
