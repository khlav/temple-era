// Closed, code-enforced set — every scope must correspond to an actual guard in code.
//
// `<resource>:read`  = view the resource's non-public data.
// `<resource>:edit`  = change it. Edit IMPLIES read (see IMPLIED_SCOPES / expandScopes): a role
//                      stores only the level it grants, and every check asks for exactly the
//                      level it needs.
// `<capability>:access` = a feature-access gate with no read/edit distinction.
// `public:read`      = everything public on the site. Every user holds it by default
//                      (DEFAULT_MEMBER_SCOPES) and logged-out visitors are treated as holding it;
//                      it exists so tokens (MCP, TEMPLE-173) can name it as a required scope.
//
// This one set is the only permission vocabulary: roles, tRPC, the v1 API, the Discord bot and
// MCP all check these strings (TEMPLE-174).
//
// Kept dependency-free (no drizzle-orm/db schema imports) so client components can import it
// directly without pulling the server-only DB schema graph into the client bundle.

/**
 * Named constants for every scope. Reference these (`SCOPE.RAIDLOG_EDIT`) rather than raw
 * string literals at call sites: renaming a scope then touches exactly one line here, and the
 * editor can find every usage.
 */
export const SCOPE = {
  PUBLIC_READ: "public:read",
  RAIDLOG_READ: "raidlog:read",
  RAIDLOG_EDIT: "raidlog:edit",
  RAIDPLAN_READ: "raidplan:read",
  RAIDPLAN_EDIT: "raidplan:edit",
  CHARACTER_READ: "character:read",
  CHARACTER_EDIT: "character:edit",
  USERPERMISSIONS_READ: "userpermissions:read",
  USERPERMISSIONS_EDIT: "userpermissions:edit",
  WORLDBUFF_READ: "worldbuff:read",
  WORLDBUFF_EDIT: "worldbuff:edit",
  ACHIEVEMENT_READ: "achievement:read",
  ACHIEVEMENT_EDIT: "achievement:edit",
  SOFTRES_READ: "softres:read",
  SQL_READ: "sql:read",
  TEMPLAR_ACCESS: "templar:access",
  API_TOKEN_ACCESS: "api-token:access",
} as const;

export type Scope = (typeof SCOPE)[keyof typeof SCOPE];

/**
 * Ordered tuple of every scope. Separate from `SCOPE` because drizzle's `pgEnum` requires a
 * readonly tuple (`[T, ...T[]]`), which `Object.values()` cannot produce.
 *
 * ORDER IS SIGNIFICANT: it is the Postgres `scope` enum's member order. The first nine are the
 * original members (`drizzle/0000_baseline.sql`), renamed in place by
 * `drizzle/0008_read_edit_scopes.sql`; the rest were appended there. Append new scopes at the end.
 */
export const SCOPES = [
  SCOPE.RAIDLOG_EDIT,
  SCOPE.RAIDPLAN_EDIT,
  SCOPE.CHARACTER_EDIT,
  SCOPE.USERPERMISSIONS_EDIT,
  SCOPE.TEMPLAR_ACCESS,
  SCOPE.SOFTRES_READ,
  SCOPE.API_TOKEN_ACCESS,
  SCOPE.WORLDBUFF_EDIT,
  SCOPE.ACHIEVEMENT_EDIT,
  SCOPE.PUBLIC_READ,
  SCOPE.RAIDLOG_READ,
  SCOPE.RAIDPLAN_READ,
  SCOPE.CHARACTER_READ,
  SCOPE.USERPERMISSIONS_READ,
  SCOPE.WORLDBUFF_READ,
  SCOPE.ACHIEVEMENT_READ,
  SCOPE.SQL_READ, // drizzle/0013
] as const;

// Compile-time guard: adding a scope to SCOPE but forgetting to list it in SCOPES (so it would
// be missing from the DB enum) is a type error here rather than a runtime migration failure.
type ScopesMissingFromTuple = Exclude<Scope, (typeof SCOPES)[number]>;
const _scopesTupleIsExhaustive: ScopesMissingFromTuple extends never ? true : never = true;
void _scopesTupleIsExhaustive;

/**
 * The permission model as the UI (role editor, MCP approval screen) presents it: one row per
 * resource with a None / Read / Edit level, plus standalone capability gates. `edit: null` means
 * the resource has a read level only.
 */
export type ScopeResource = {
  key: string;
  label: string;
  read: Scope;
  edit: Scope | null;
  readDescription: string;
  editDescription: string | null;
};

export const SCOPE_RESOURCES: readonly ScopeResource[] = [
  {
    key: "raidlog",
    label: "Raids & logs",
    read: SCOPE.RAIDLOG_READ,
    edit: SCOPE.RAIDLOG_EDIT,
    readDescription: "view raid management data.",
    editDescription: "create/edit raids, import and refresh WCL raid logs, manage the raid bench.",
  },
  {
    key: "raidplan",
    label: "Raid plans",
    read: SCOPE.RAIDPLAN_READ,
    edit: SCOPE.RAIDPLAN_EDIT,
    readDescription: "view private raid plans, templates, rosters and Raid Helper signups.",
    editDescription:
      "manage raid plans, templates, roster and character assignments, Raid Helper signup matching.",
  },
  {
    key: "character",
    label: "Characters",
    read: SCOPE.CHARACTER_READ,
    edit: SCOPE.CHARACTER_EDIT,
    readDescription: "view non-public character data.",
    editDescription: "link character families (primary/secondary) and update character records.",
  },
  {
    key: "worldbuff",
    label: "World buffs",
    read: SCOPE.WORLDBUFF_READ,
    edit: SCOPE.WORLDBUFF_EDIT,
    readDescription: "view past world-buff turn-ins and management data.",
    editDescription:
      "mark world-buff turn-ins as dropped, and create/cancel scheduled assignments.",
  },
  {
    key: "achievement",
    label: "Achievements",
    read: SCOPE.ACHIEVEMENT_READ,
    edit: SCOPE.ACHIEVEMENT_EDIT,
    readDescription: "view hidden/custom achievements and achievement management data.",
    editDescription:
      "create custom achievement awards and grant them to characters, and mark achievement reveals seen on others' behalf.",
  },
  {
    key: "softres",
    label: "SoftRes",
    read: SCOPE.SOFTRES_READ,
    edit: null,
    readDescription: "view SoftRes scans and create SRs.",
    editDescription: null,
  },
  {
    key: "sql",
    label: "SQL reporting",
    read: SCOPE.SQL_READ,
    edit: null,
    readDescription:
      "run read-only SQL over the reporting tables (raids, attendance, characters, raid plans including private ones, achievements including hidden ones). Through connected apps only.",
    editDescription: null,
  },
  {
    key: "userpermissions",
    label: "Users & permissions",
    read: SCOPE.USERPERMISSIONS_READ,
    edit: SCOPE.USERPERMISSIONS_EDIT,
    readDescription: "view users, roles, scopes and Discord role sync bindings.",
    editDescription: "manage user permissions, roles, scopes, and Discord role sync bindings.",
  },
];

/** Feature gates with no read/edit split, shown as plain on/off grants. */
export const CAPABILITY_SCOPES: readonly { scope: Scope; label: string; description: string }[] = [
  {
    scope: SCOPE.TEMPLAR_ACCESS,
    label: "Templar",
    description: "opt into the Templar Discord bot proxy.",
  },
  {
    scope: SCOPE.API_TOKEN_ACCESS,
    label: "API token",
    description: "generate a personal API token.",
  },
];

/** One-line description of what a scope grants, for the role editor's scope reference. */
export function describeScope(scope: Scope): string {
  if (scope === SCOPE.PUBLIC_READ) {
    return "view everything public on the site. Every user holds it; it is never assigned to a role.";
  }
  for (const r of SCOPE_RESOURCES) {
    if (r.read === scope) {
      return r.edit === null ? r.readDescription : `${r.readDescription} (included in ${r.edit}.)`;
    }
    if (r.edit === scope) return r.editDescription ?? "";
  }
  return CAPABILITY_SCOPES.find((c) => c.scope === scope)?.description ?? "";
}

/**
 * Scopes a holder of the key scope also holds. The single place the "edit includes read" rule
 * lives — `expandScopes` applies it, and `can` goes through `expandScopes`.
 */
export const IMPLIED_SCOPES: Readonly<Partial<Record<Scope, readonly Scope[]>>> =
  Object.fromEntries(SCOPE_RESOURCES.filter((r) => r.edit !== null).map((r) => [r.edit, [r.read]]));

/** Adds every implied scope (edit → read), de-duplicated, in SCOPES order. */
export function expandScopes(scopes: readonly Scope[]): Scope[] {
  const held = new Set<Scope>(scopes);
  for (const scope of scopes) {
    for (const implied of IMPLIED_SCOPES[scope] ?? []) held.add(implied);
  }
  return SCOPES.filter((s) => held.has(s));
}

/**
 * What a role should store for a requested scope list: implied scopes removed (read is dropped
 * where its edit is present) and `public:read` removed (every user holds it by default), in SCOPES
 * order. Keeps role rows minimal so the role list shows exactly the level each resource grants.
 */
export function normalizeRoleScopes(scopes: readonly Scope[]): Scope[] {
  const held = new Set<Scope>(scopes);
  held.delete(SCOPE.PUBLIC_READ);
  for (const scope of scopes) {
    for (const implied of IMPLIED_SCOPES[scope] ?? []) held.delete(implied);
  }
  return SCOPES.filter((s) => held.has(s));
}

/**
 * The one permission check. Use it instead of `scopes.includes(SCOPE.X)`: it applies the implied
 * scopes, so a check never depends on whether its caller's scope list was already expanded.
 * Accepts the shapes call sites actually have (a session user, a v1 token user, a raw list), and
 * treats a missing list as holding nothing.
 */
export function can(
  holder: { scopes?: readonly Scope[] | null } | readonly Scope[] | null | undefined,
  scope: Scope,
): boolean {
  const scopes = Array.isArray(holder)
    ? (holder as readonly Scope[])
    : ((holder as { scopes?: readonly Scope[] | null } | null | undefined)?.scopes ?? []);
  if (scopes.includes(scope)) return true;
  return scopes.some((held) => IMPLIED_SCOPES[held]?.includes(scope) ?? false);
}

// Sentinel id/name for the synthetic, env-derived Superadmin role (see SUPERADMIN_DISCORD_IDS).
// It has no row in `role`, and deliberately isn't a uuid so it can't collide with one. Lives here
// rather than in access-service.ts so client components can import it without pulling the
// server-only DB graph into the client bundle.
export const SUPERADMIN_ROLE_ID = "superadmin";
export const SUPERADMIN_ROLE_NAME = "Superadmin";
