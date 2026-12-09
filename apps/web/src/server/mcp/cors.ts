/*
 * CORS for /mcp, so browser-based MCP clients can call it (TEMPLE-173). Authentication is a bearer
 * token, never a cookie, so allowing any origin exposes nothing a token holder could not already
 * reach; credentials are not allowed.
 */

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  // A browser client must read the 401 challenge to discover where to authorize.
  "Access-Control-Expose-Headers": "WWW-Authenticate, MCP-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};

export function mcpPreflight() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function withMcpCors(handler: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    const res = await handler(req);
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  };
}
