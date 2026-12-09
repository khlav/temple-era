import { mcpRouteHandler } from "~/server/mcp/handler";

// The MCP endpoint (TEMPLE-173). Auth, scopes and tools: src/server/mcp/handler.ts.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export { mcpRouteHandler as GET, mcpRouteHandler as POST, mcpRouteHandler as DELETE };
