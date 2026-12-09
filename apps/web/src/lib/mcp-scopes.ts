import {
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

/** Who may connect an MCP client: the same people who may create a personal API token. */
export const MCP_CONNECT_SCOPE: Scope = SCOPE.API_TOKEN_ACCESS;

export type ResourceLevel = "none" | "read" | "edit";

/** The resources a connection can be granted, with the highest level this user could grant. */
export function grantableResources(held: readonly Scope[]) {
  return SCOPE_RESOURCES.map((resource) => {
    const max: ResourceLevel =
      resource.edit && can(held, resource.edit)
        ? "edit"
        : can(held, resource.read)
          ? "read"
          : "none";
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
export function capConnectionGrant(requested: readonly Scope[], held: readonly Scope[]): Scope[] {
  const allowed = grantableScopes(held);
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
  const capabilities = new Set<Scope>([SCOPE.TEMPLAR_ACCESS, SCOPE.API_TOKEN_ACCESS]);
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
export function initialLevels(
  requested: readonly Scope[],
  held: readonly Scope[],
): Record<string, ResourceLevel> {
  const asked: readonly Scope[] = requested.filter((s) => s !== SCOPE.PUBLIC_READ);
  const levels: Record<string, ResourceLevel> = {};
  for (const { resource, max } of grantableResources(held)) {
    let level: ResourceLevel;
    if (asked.length === 0) level = "read";
    else if (resource.edit && asked.includes(resource.edit)) level = "edit";
    else if (asked.includes(resource.read)) level = "read";
    else level = "none";
    levels[resource.key] = level === "edit" && max !== "edit" ? "read" : level;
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
