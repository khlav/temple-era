import { McpServer, createMcpHandler, type AuthInfo } from "@modelcontextprotocol/server";
import { withMcpAuth } from "mcp-handler";
import { can, type Scope } from "~/lib/scopes";
import { MCP_CONNECT_SCOPE, effectiveConnectionScopes } from "~/lib/mcp-scopes";
import { createDiscordRouteCaller } from "~/server/api/discord-trpc-caller";
import { recordToolCall, verifyAccessToken } from "~/server/oauth/oauth-service";
import { resolveUserAccess } from "~/server/services/access-service";
import { registerMcpTools } from "~/server/mcp/tools";

/*
 * The /mcp endpoint (TEMPLE-173): stateless Streamable HTTP, one McpServer per request, built for
 * the caller's connection. Only the tools its effective scopes allow are registered, so tools/list
 * shows nothing the connection cannot call, and each call still goes through the tRPC procedure's
 * own scope gate with a session holding only those scopes.
 */

export const MCP_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";

type McpAuthExtra = {
  userId: string;
  connectionId: string;
  user: { name: string | null; image: string | null; characterId: number | null };
};

/** Bearer token → AuthInfo whose `scopes` are the connection's effective scopes, or undefined. */
export async function verifyMcpToken(
  _req: Request,
  bearerToken?: string,
): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined;
  const verified = await verifyAccessToken(bearerToken);
  if (!verified) return undefined;

  const access = await resolveUserAccess(verified.userId);
  // Losing the right to connect MCP clients ends every connection at once.
  if (!can(access.scopes, MCP_CONNECT_SCOPE)) return undefined;

  const extra: McpAuthExtra = {
    userId: verified.userId,
    connectionId: verified.connectionId,
    user: verified.user,
  };
  return {
    token: bearerToken,
    clientId: verified.clientId,
    scopes: effectiveConnectionScopes(verified.grant, access.scopes),
    expiresAt: Math.floor(verified.expiresAt.getTime() / 1000),
    extra,
  };
}

/** A tRPC caller acting as the user, but holding only the connection's scopes. */
export function createConnectionCaller(extra: McpAuthExtra, scopes: Scope[]) {
  return createDiscordRouteCaller({
    id: extra.userId,
    name: extra.user.name,
    email: null,
    image: extra.user.image,
    characterId: extra.user.characterId,
    // The legacy booleans grant nothing to a connection: only `scopes` decide.
    isRaidManager: false,
    isAdmin: false,
    isSuperadmin: false,
    scopes,
  });
}

/** Builds the server for one request. Exported for tests. */
export function buildMcpServer(authInfo: AuthInfo | undefined): McpServer {
  const server = new McpServer(
    { name: "temple-era", version: "1.0.0" },
    {
      instructions:
        "Temple is a World of Warcraft Classic guild. These tools read and manage its raids, " +
        "attendance, characters, raid plans, world buffs and achievements on temple-era.com. " +
        "The tools offered depend on what the user allowed this connection to do.",
    },
  );
  const extra = authInfo?.extra as McpAuthExtra | undefined;
  if (!authInfo || !extra) return server;
  const scopes = authInfo.scopes as Scope[];
  registerMcpTools(server, scopes, createConnectionCaller(extra, scopes), (record) =>
    recordToolCall({ connectionId: extra.connectionId, ...record }),
  );
  return server;
}

const sdkHandler = createMcpHandler((ctx) => buildMcpServer(ctx.authInfo), { legacy: "stateless" });

export const mcpRouteHandler = withMcpAuth(
  (req) => sdkHandler.fetch(req, { authInfo: req.auth }),
  verifyMcpToken,
  { required: true, resourceMetadataPath: MCP_RESOURCE_METADATA_PATH },
);
