-- TEMPLE-173: sql:read gates the MCP query_sql tool. Read-only resource scope, granted to no role
-- here: an Admin grants it deliberately. Guarded like 0008 so a re-run is a no-op.
ALTER TYPE "public"."scope" ADD VALUE IF NOT EXISTS 'sql:read';
