import { MCP_PATH, canonicalResource, publicOrigin } from "~/server/oauth/oauth-core";
import { corsPreflight, oauthJson, readFormBody } from "~/server/oauth/oauth-http";
import { exchangeAuthorizationCode, refreshAccessToken } from "~/server/oauth/oauth-service";

// OAuth 2.1 token endpoint: authorization_code (with PKCE) and refresh_token (rotated) (TEMPLE-173).
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const form = await readFormBody(request);
  const grantType = form.get("grant_type");
  const clientId = form.get("client_id");
  if (!clientId)
    return oauthJson({ error: "invalid_client", error_description: "client_id is required" }, 401);

  const resource = canonicalResource(form.get("resource"));
  if (resource && resource !== `${publicOrigin(request)}${MCP_PATH}`) {
    return oauthJson({ error: "invalid_target", error_description: "unknown resource" }, 400);
  }

  if (grantType === "authorization_code") {
    const code = form.get("code");
    const redirectUri = form.get("redirect_uri");
    const codeVerifier = form.get("code_verifier");
    if (!code || !redirectUri || !codeVerifier) {
      return oauthJson(
        {
          error: "invalid_request",
          error_description: "code, redirect_uri and code_verifier are required",
        },
        400,
      );
    }
    const result = await exchangeAuthorizationCode({
      code,
      clientId,
      redirectUri,
      codeVerifier,
      resource,
    });
    return "error" in result ? oauthJson(result, 400) : oauthJson(result);
  }

  if (grantType === "refresh_token") {
    const refreshToken = form.get("refresh_token");
    if (!refreshToken) {
      return oauthJson(
        { error: "invalid_request", error_description: "refresh_token is required" },
        400,
      );
    }
    const result = await refreshAccessToken({ refreshToken, clientId });
    return "error" in result ? oauthJson(result, 400) : oauthJson(result);
  }

  return oauthJson({ error: "unsupported_grant_type" }, 400);
}

export const OPTIONS = corsPreflight;
