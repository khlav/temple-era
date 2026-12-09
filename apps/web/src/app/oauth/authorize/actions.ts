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

const authorizePage = (params: AuthorizeParams) =>
  `/oauth/authorize?${new URLSearchParams(params as Record<string, string>)}`;

/**
 * Both actions check the session before validating, as the page does: validating can fetch a
 * client's metadata document, which an anonymous caller must not be able to trigger.
 */
export async function denyAuthorization(params: AuthorizeParams) {
  const session = await auth();
  if (!session?.user) redirect(authorizePage(params));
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
  const session = await auth();
  // Without a session, or without the right to connect, the page explains what to do.
  if (!session?.user || !can(session.user, MCP_CONNECT_SCOPE)) redirect(authorizePage(params));

  const origin = await currentOrigin();
  const validation = await validateAuthorizeRequest(params, origin);
  if (validation.kind === "fatal") redirect("/");
  if (validation.kind === "redirect") redirect(validation.url);
  const { request } = validation;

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
