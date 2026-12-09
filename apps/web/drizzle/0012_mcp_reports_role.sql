-- TEMPLE-173: the login identity behind the MCP query_sql tool. Like `templar`, it is a member of
-- reports_readonly and nothing else, so the database itself limits what any query can see: the
-- explicit SELECT allow-list in 0001 (no auth_*, no access-control, no oauth_* tables). It holds no
-- other membership, so SET ROLE cannot reach anything wider.
--
-- The password is set out-of-band, as templar's is, and the connection string goes in Doppler as
-- DATABASE_REPORTS_URL. Until both exist the tool is simply not offered.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'mcp_reports') THEN
    CREATE ROLE mcp_reports LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END
$$;
--> statement-breakpoint
GRANT reports_readonly TO mcp_reports;
--> statement-breakpoint
-- Login-role settings apply to sessions that authenticate as mcp_reports (unlike reports_readonly's,
-- see 0002). The app also opens each query in a READ ONLY transaction with its own timeout.
ALTER ROLE mcp_reports SET default_transaction_read_only = on;
--> statement-breakpoint
ALTER ROLE mcp_reports SET statement_timeout = '10s';
--> statement-breakpoint
ALTER ROLE mcp_reports SET idle_in_transaction_session_timeout = '15s';
--> statement-breakpoint
ALTER ROLE mcp_reports CONNECTION LIMIT 5;
--> statement-breakpoint
COMMENT ON ROLE mcp_reports IS
  'Read-only SQL for the MCP query_sql tool (TEMPLE-173). Member of reports_readonly only.';
