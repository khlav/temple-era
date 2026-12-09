import { corsPreflight, oauthJson, protectedResourceMetadata } from "~/server/oauth/oauth-http";

// RFC 9728 metadata for the /mcp resource, at its path-suffixed location (what /mcp's 401 names).
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return oauthJson(protectedResourceMetadata(request));
}

export const OPTIONS = corsPreflight;
