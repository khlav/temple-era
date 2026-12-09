"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { logger } from "~/lib/logger";
import { can } from "~/lib/scopes";
import {
  MCP_CONNECT_SCOPE,
  capConnectionGrant,
  scopesForLevels,
  type ResourceLevel,
} from "~/lib/mcp-scopes";
import { auth, signIn } from "~/server/auth";
import { MCP_OFFERED_LEVELS } from "~/server/mcp/tools";
import { publicOrigin } from "~/server/oauth/oauth-core";
import {
  redirectWith,
  validateAuthorizeRequest,
  type AuthorizeParams,
} from "~/server/oauth/authorize-request";
import { approveAuthorization } from "~/server/oauth/oauth-service";

/*
 * The consent screen's actions (TEMPLE-173). Each re-validates the original authorize request and
 * re-reads the session: the levels posted from the browser are capped at what the user holds.
 */

async function currentOrigin() {
  const h = await headers();
  return publicOrigin(new Request("http://internal/", { headers: h }));
}

export async function signInForAuthorize(returnTo: string) {
  // Only ever back to this same page.
  if (!returnTo.startsWith("/oauth/authorize?")) returnTo = "/oauth/authorize";
  await signIn("discord", { redirectTo: returnTo });
}

export async function denyAuthorization(params: AuthorizeParams) {
  const origin = await currentOrigin();
  const validation = await validateAuthorizeRequest(params, origin);
  if (validation.kind === "fatal") redirect("/");
  if (validation.kind === "redirect") redirect(validation.url);
  const { request } = validation;
  redirect(
    redirectWith(
      request.redirectUri,
      { error: "access_denied", error_description: "the user declined", state: request.state },
      origin,
    ),
  );
}

export async function approveAuthorizationAction(
  params: AuthorizeParams,
  levels: Record<string, ResourceLevel>,
) {
  const origin = await currentOrigin();
  const validation = await validateAuthorizeRequest(params, origin);
  if (validation.kind === "fatal") redirect("/");
  if (validation.kind === "redirect") redirect(validation.url);
  const { request } = validation;

  const session = await auth();
  if (!session?.user)
    redirect(`/oauth/authorize?${new URLSearchParams(params as Record<string, string>)}`);
  if (!can(session.user, MCP_CONNECT_SCOPE)) {
    redirect(
      redirectWith(
        request.redirectUri,
        { error: "access_denied", error_description: "not permitted", state: request.state },
        origin,
      ),
    );
  }

  const scopes = capConnectionGrant(
    scopesForLevels(levels),
    session.user.scopes,
    MCP_OFFERED_LEVELS,
  );
  const code = await approveAuthorization({
    userId: session.user.id,
    clientId: request.clientId,
    scopes,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    resource: request.resource,
  });
  logger.info(
    { userId: session.user.id, clientId: request.clientId, scopes },
    "MCP connection approved",
  );
  redirect(redirectWith(request.redirectUri, { code, state: request.state }, origin));
}
