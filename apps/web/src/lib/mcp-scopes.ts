import {
  CAPABILITY_SCOPES,
  SCOPE,
  SCOPE_RESOURCES,
  can,
  expandScopes,
  normalizeRoleScopes,
  type Scope,
} from "~/lib/scopes";

/*
 * What an MCP connection may do (TEMPLE-173). A user grants a connection a level per resource
 * (None / Read / Edit), never above their own. Every request is then served with
 *
 *     expand(grant) ∩ expand(the user's live scopes)
 *
 * so a later role change narrows every connection at once, and a connection can never outgrow
 * the user. public:read is always included and cannot be turned off: it is what lets a connection
 * read anything at all, the same default every signed-in user has.
 *
 * Capability gates (templar:access, api-token:access) are never granted to a connection; they
 * gate features of the site itself, not data.
 */

/**
 * Who may connect an MCP client: the same people who may create a personal API token. The Raid
 * Manager and Admin system roles both carry it (Admin since migration 0010).
 */
export const MCP_CONNECT_SCOPE: Scope = SCOPE.API_TOKEN_ACCESS;

export type ResourceLevel = "none" | "read" | "edit";

const RANK: Record<ResourceLevel, number> = { none: 0, read: 1, edit: 2 };
const lower = (a: ResourceLevel, b: ResourceLevel) => (RANK[a] <= RANK[b] ? a : b);

/** The highest level, per resource key, that any MCP tool actually uses. */
export type OfferedLevels = Readonly<Record<string, ResourceLevel>>;

/**
 * The resources a connection can be granted, with the highest level this user could grant. With
 * `offered`, a level no tool uses is not offered: granting Edit on an area with only read tools
 * would promise something the connection cannot do.
 */
export function grantableResources(held: readonly Scope[], offered?: OfferedLevels) {
  return SCOPE_RESOURCES.map((resource) => {
    const userMax: ResourceLevel =
      resource.edit && can(held, resource.edit)
        ? "edit"
        : can(held, resource.read)
          ? "read"
          : "none";
    const max = offered ? lower(userMax, offered[resource.key] ?? "none") : userMax;
    return { resource, max };
  }).filter((r) => r.max !== "none");
}

/** Every scope a connection could ever hold for this user. */
function grantableScopes(held: readonly Scope[]): Set<Scope> {
  const live = new Set(expandScopes(held));
  const resourceScopes = new Set<Scope>(
    SCOPE_RESOURCES.flatMap((r) => (r.edit ? [r.read, r.edit] : [r.read])),
  );
  return new Set([...live].filter((s) => resourceScopes.has(s)));
}

/**
 * The grant to store for a connection: the requested scopes, capped at what the user holds, with
 * public:read always present and implied reads dropped.
 */
export function capConnectionGrant(
  requested: readonly Scope[],
  held: readonly Scope[],
  offered?: OfferedLevels,
): Scope[] {
  const allowed = grantableScopes(held);
  if (offered) {
    for (const r of SCOPE_RESOURCES) {
      const level = offered[r.key] ?? "none";
      if (level !== "edit" && r.edit) allowed.delete(r.edit);
      if (level === "none") allowed.delete(r.read);
    }
  }
  const kept = expandScopes(requested).filter((s) => allowed.has(s));
  return [SCOPE.PUBLIC_READ, ...normalizeRoleScopes(kept)];
}

/** The scopes a request on this connection is served with. */
export function effectiveConnectionScopes(
  grant: readonly Scope[],
  held: readonly Scope[],
): Scope[] {
  const live = new Set(expandScopes(held));
  const scoped = expandScopes(grant).filter((s) => live.has(s) && s !== SCOPE.PUBLIC_READ);
  const capabilities = new Set<Scope>(CAPABILITY_SCOPES.map((c) => c.scope));
  return [SCOPE.PUBLIC_READ, ...scoped.filter((s) => !capabilities.has(s))];
}

/** Parses an OAuth `scope` parameter, keeping only names this site knows. */
export function parseScopeParam(scope: string | null | undefined): Scope[] {
  if (!scope) return [];
  const known = new Set<string>(MCP_SCOPES_SUPPORTED);
  return scope
    .split(/\s+/)
    .filter((s) => known.has(s))
    .map((s) => s as Scope);
}

/**
 * The consent screen's starting selection: what the client asked for if it asked for anything,
 * otherwise read access to everything the user can read. Edit is never preselected unasked.
 */
/**
 * Areas the consent screen never pre-selects for an app that named no scopes: the user turns them
 * on deliberately. SQL reaches whole tables at once (private plans, hidden achievements); user
 * permissions read who holds what.
 */
export const OPT_IN_RESOURCES: ReadonlySet<string> = new Set(["sql", "userpermissions"]);

export function initialLevels(
  requested: readonly Scope[],
  held: readonly Scope[],
  offered?: OfferedLevels,
): Record<string, ResourceLevel> {
  const asked: readonly Scope[] = requested.filter((s) => s !== SCOPE.PUBLIC_READ);
  const levels: Record<string, ResourceLevel> = {};
  for (const { resource, max } of grantableResources(held, offered)) {
    let level: ResourceLevel;
    if (asked.length === 0) level = OPT_IN_RESOURCES.has(resource.key) ? "none" : "read";
    else if (resource.edit && asked.includes(resource.edit)) level = "edit";
    else if (asked.includes(resource.read)) level = "read";
    else level = "none";
    levels[resource.key] = lower(level, max);
  }
  return levels;
}

/** The scopes a set of consent-screen levels stands for. */
export function scopesForLevels(levels: Record<string, ResourceLevel>): Scope[] {
  return SCOPE_RESOURCES.flatMap((r) => {
    const level = levels[r.key];
    if (level === "edit" && r.edit) return [r.edit];
    if (level === "read" || level === "edit") return [r.read];
    return [];
  });
}

/** Every scope name a client may request, for the authorization server metadata. */
export const MCP_SCOPES_SUPPORTED: readonly Scope[] = [
  SCOPE.PUBLIC_READ,
  ...SCOPE_RESOURCES.flatMap((r) => (r.edit ? [r.read, r.edit] : [r.read])),
];
