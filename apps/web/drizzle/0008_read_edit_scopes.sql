-- TEMPLE-174: one scope vocabulary, split into read and edit levels (edit implies read).
--
-- 1. Rename every `<resource>:manage` to `<resource>:edit`, and `softres:access` to
--    `softres:read`. RENAME VALUE rewrites the enum label in place, so every `role.scopes`
--    array that held the old value now holds the new one with no data rewrite, and the enum's
--    member order (which ~/lib/scopes.ts SCOPES mirrors) is unchanged. Nobody's effective access
--    changes: `X:edit` grants exactly what `X:manage` did, and implies `X:read` in code.
-- 2. Append `public:read` and the new `<resource>:read` values. Nothing is granted them here:
--    `public:read` is a code-side default for every user, and read-only grants are made later
--    through the role editor.
--
-- Each step is guarded so a re-run is a no-op. ADD VALUE inside the migration transaction is
-- fine on Postgres 12+ because nothing in this transaction uses the new values.

DO $$
DECLARE
  pair text[];
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ['raidlog:manage', 'raidlog:edit'],
    ['raidplan:manage', 'raidplan:edit'],
    ['character:manage', 'character:edit'],
    ['userpermissions:manage', 'userpermissions:edit'],
    ['softres:access', 'softres:read'],
    ['worldbuff:manage', 'worldbuff:edit'],
    ['achievement:manage', 'achievement:edit']
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'scope' AND e.enumlabel = pair[1]
    ) THEN
      EXECUTE format('ALTER TYPE "public"."scope" RENAME VALUE %L TO %L', pair[1], pair[2]);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TYPE "public"."scope" ADD VALUE IF NOT EXISTS 'public:read';--> statement-breakpoint
ALTER TYPE "public"."scope" ADD VALUE IF NOT EXISTS 'raidlog:read';--> statement-breakpoint
ALTER TYPE "public"."scope" ADD VALUE IF NOT EXISTS 'raidplan:read';--> statement-breakpoint
ALTER TYPE "public"."scope" ADD VALUE IF NOT EXISTS 'character:read';--> statement-breakpoint
ALTER TYPE "public"."scope" ADD VALUE IF NOT EXISTS 'userpermissions:read';--> statement-breakpoint
ALTER TYPE "public"."scope" ADD VALUE IF NOT EXISTS 'worldbuff:read';--> statement-breakpoint
ALTER TYPE "public"."scope" ADD VALUE IF NOT EXISTS 'achievement:read';
