import { NextResponse } from "next/server";
import { MCP_SCOPES_SUPPORTED } from "~/lib/mcp-scopes";
import { MCP_DISPLAY_NAME, MCP_PATH, publicOrigin } from "~/server/oauth/oauth-core";

/*
 * HTTP pieces shared by the OAuth endpoints. They take no cookies, so they answer cross-origin
 * requests from browser-based MCP clients.
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Cache-Control": "no-store",
};

export function oauthJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: CORS_HEADERS });
}

export function corsPreflight() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

/** RFC 8414 authorization server metadata. */
export function authorizationServerMetadata(request: Request) {
  const issuer = publicOrigin(request);
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    // An https client_id is fetched as its own metadata document (client-metadata.ts).
    client_id_metadata_document_supported: true,
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: MCP_SCOPES_SUPPORTED,
  };
}

/** RFC 9728 protected resource metadata for /mcp. */
export function protectedResourceMetadata(request: Request) {
  const origin = publicOrigin(request);
  return {
    resource: `${origin}${MCP_PATH}`,
    authorization_servers: [origin],
    scopes_supported: MCP_SCOPES_SUPPORTED,
    bearer_methods_supported: ["header"],
    resource_name: MCP_DISPLAY_NAME,
    resource_documentation: `${origin}/profile`,
  };
}

/** Reads an application/x-www-form-urlencoded (or JSON) token-endpoint body. */
export async function readFormBody(request: Request): Promise<URLSearchParams> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return new URLSearchParams(
      Object.entries(body).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])),
    );
  }
  return new URLSearchParams(await request.text());
}
