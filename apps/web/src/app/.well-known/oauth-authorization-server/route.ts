import { authorizationServerMetadata, corsPreflight, oauthJson } from "~/server/oauth/oauth-http";

// RFC 8414 authorization server metadata (TEMPLE-173).
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return oauthJson(authorizationServerMetadata(request));
}

export const OPTIONS = corsPreflight;
