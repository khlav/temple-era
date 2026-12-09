import { mcpRouteHandler } from "~/server/mcp/handler";
import { withMcpCors, mcpPreflight } from "~/server/mcp/cors";

// The MCP endpoint (TEMPLE-173). Auth, scopes and tools: src/server/mcp/handler.ts.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const handler = withMcpCors(mcpRouteHandler);

export { handler as GET, handler as POST, handler as DELETE };
export const OPTIONS = mcpPreflight;
