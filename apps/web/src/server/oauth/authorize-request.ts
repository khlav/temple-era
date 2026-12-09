import type { Scope } from "~/lib/scopes";
import { parseScopeParam } from "~/lib/mcp-scopes";
import { MCP_PATH, isValidCodeChallenge, redirectUriMatches } from "~/server/oauth/oauth-core";
import { getClient } from "~/server/oauth/oauth-service";

/*
 * Validates an /oauth/authorize request (TEMPLE-173). The consent page and its server actions
 * both run it on the raw parameters, so nothing the browser posts back is trusted.
 *
 * An unknown client or an unregistered redirect_uri is shown on the page and never redirected to
 * (RFC 6749 §4.1.2.1): redirecting there would make this an open redirector.
 */

export type AuthorizeParams = Record<string, string | undefined>;

export type ValidAuthorizeRequest = {
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | undefined;
  requestedScopes: Scope[];
  resource: string | null;
};

export type AuthorizeValidation =
  | { kind: "fatal"; message: string }
  | { kind: "redirect"; url: string }
  | { kind: "ok"; request: ValidAuthorizeRequest };

export function redirectWith(
  redirectUri: string,
  params: Record<string, string | undefined>,
  issuer: string,
): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  // RFC 9207: lets the client confirm which server answered.
  url.searchParams.set("iss", issuer);
  return url.toString();
}

export async function validateAuthorizeRequest(
  params: AuthorizeParams,
  origin: string,
): Promise<AuthorizeValidation> {
  const clientId = params.client_id;
  if (!clientId) return { kind: "fatal", message: "The app did not say who it is (no client_id)." };
  const client = await getClient(clientId);
  if (!client) return { kind: "fatal", message: "This app is not registered with Temple." };

  const redirectUri = params.redirect_uri;
  if (!redirectUri || !redirectUriMatches(redirectUri, client.redirectUris)) {
    return {
      kind: "fatal",
      message: "This app asked to return to an address it did not register.",
    };
  }

  const fail = (error: string, description: string) => ({
    kind: "redirect" as const,
    url: redirectWith(
      redirectUri,
      { error, error_description: description, state: params.state },
      origin,
    ),
  });

  if (params.response_type !== "code")
    return fail("unsupported_response_type", "response_type must be code");
  if (params.code_challenge_method !== "S256" || !isValidCodeChallenge(params.code_challenge)) {
    return fail("invalid_request", "PKCE with code_challenge_method S256 is required");
  }
  const resource = params.resource ?? null;
  if (resource && resource.replace(/\/+$/, "") !== `${origin}${MCP_PATH}`) {
    return fail("invalid_target", "unknown resource");
  }

  return {
    kind: "ok",
    request: {
      clientId,
      clientName: client.name,
      redirectUri,
      codeChallenge: params.code_challenge!,
      state: params.state,
      requestedScopes: parseScopeParam(params.scope),
      resource,
    },
  };
}
