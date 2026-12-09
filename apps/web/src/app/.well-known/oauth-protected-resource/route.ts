import { corsPreflight, oauthJson, protectedResourceMetadata } from "~/server/oauth/oauth-http";

// RFC 9728 metadata at the root location, for clients that do not append the resource path.
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return oauthJson(protectedResourceMetadata(request));
}

export const OPTIONS = corsPreflight;
