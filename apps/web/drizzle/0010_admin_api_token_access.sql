-- TEMPLE-173: the Admin system role can create a personal API token and connect MCP apps, like
-- Raid Manager. Appends api-token:access once; re-running changes nothing. isRaidManager no longer
-- counts api-token:access (access-service.ts), so Admins do not start resolving as raid managers.
UPDATE "role"
SET "scopes" = array_append("scopes", 'api-token:access'::scope),
    "updated_at" = now()
WHERE "id" = '00000000-0000-0000-0000-000000000002'
  AND NOT ('api-token:access'::scope = ANY ("scopes"));
