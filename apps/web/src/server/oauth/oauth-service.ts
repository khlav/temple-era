import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { db } from "~/server/db";
import { users } from "~/server/db/models/auth-schema";
import {
  oauthAuthorizationCodes,
  oauthClients,
  oauthConnections,
  oauthTokens,
} from "~/server/db/models/oauth-schema";
import type { Scope } from "~/lib/scopes";
import { can } from "~/lib/scopes";
import { MCP_CONNECT_SCOPE } from "~/lib/mcp-scopes";
import { resolveUserAccess } from "~/server/services/access-service";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTHORIZATION_CODE_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  hashSecret,
  newSecret,
  verifyPkceS256,
} from "~/server/oauth/oauth-core";

/*
 * The stateful half of the MCP authorization server (TEMPLE-173). Codes and refresh tokens are
 * spent with a single conditional UPDATE, so a replayed one is never accepted twice even under
 * concurrent requests.
 */

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
};

export type TokenError = {
  error: "invalid_grant" | "invalid_client" | "invalid_request";
  error_description: string;
};

const seconds = (n: number) => new Date(Date.now() + n * 1000);

export async function registerClient(name: string, redirectUris: string[]) {
  const id = newSecret("client");
  await db.insert(oauthClients).values({ id, name, redirectUris });
  return { id, name, redirectUris };
}

export async function getClient(id: string) {
  return (await db.select().from(oauthClients).where(eq(oauthClients.id, id)).limit(1))[0] ?? null;
}

/** Records the user's consent as a new connection and returns a one-time code for it. */
export async function approveAuthorization(input: {
  userId: string;
  clientId: string;
  scopes: Scope[];
  redirectUri: string;
  codeChallenge: string;
  resource: string | null;
}): Promise<string> {
  const code = newSecret("code");
  await db.transaction(async (tx) => {
    const [connection] = await tx
      .insert(oauthConnections)
      .values({ userId: input.userId, clientId: input.clientId, scopes: input.scopes })
      .returning({ id: oauthConnections.id });
    await tx.insert(oauthAuthorizationCodes).values({
      codeHash: hashSecret(code),
      connectionId: connection!.id,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      resource: input.resource,
      expiresAt: seconds(AUTHORIZATION_CODE_TTL_SECONDS),
    });
  });
  return code;
}

async function issueTokens(connectionId: string, scopes: readonly Scope[]): Promise<TokenResponse> {
  const access = newSecret("access");
  const refresh = newSecret("refresh");
  await db.insert(oauthTokens).values({
    connectionId,
    accessTokenHash: hashSecret(access),
    refreshTokenHash: hashSecret(refresh),
    accessExpiresAt: seconds(ACCESS_TOKEN_TTL_SECONDS),
    refreshExpiresAt: seconds(REFRESH_TOKEN_TTL_SECONDS),
  });
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refresh,
    scope: scopes.join(" "),
  };
}

async function revokeConnectionTokens(connectionId: string) {
  await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(oauthTokens.connectionId, connectionId), isNull(oauthTokens.revokedAt)));
}

/** A live connection whose user may still connect MCP clients, or null. */
async function usableConnection(connectionId: string, clientId?: string) {
  const [connection] = await db
    .select()
    .from(oauthConnections)
    .where(and(eq(oauthConnections.id, connectionId), isNull(oauthConnections.revokedAt)))
    .limit(1);
  if (!connection || (clientId && connection.clientId !== clientId)) return null;
  const access = await resolveUserAccess(connection.userId);
  if (!can(access.scopes, MCP_CONNECT_SCOPE)) return null;
  return connection;
}

export async function exchangeAuthorizationCode(input: {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
  resource: string | null;
}): Promise<TokenResponse | TokenError> {
  const codeHash = hashSecret(input.code);
  const [spent] = await db
    .update(oauthAuthorizationCodes)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(oauthAuthorizationCodes.codeHash, codeHash),
        isNull(oauthAuthorizationCodes.consumedAt),
        gt(oauthAuthorizationCodes.expiresAt, new Date()),
      ),
    )
    .returning();

  if (!spent) {
    // A code presented twice was probably intercepted: per OAuth 2.1 §4.1.3, revoke what it issued.
    const [reused] = await db
      .select({ connectionId: oauthAuthorizationCodes.connectionId })
      .from(oauthAuthorizationCodes)
      .where(eq(oauthAuthorizationCodes.codeHash, codeHash))
      .limit(1);
    if (reused) await revokeConnectionTokens(reused.connectionId);
    return {
      error: "invalid_grant",
      error_description: "authorization code is invalid or expired",
    };
  }

  if (spent.redirectUri !== input.redirectUri) {
    return { error: "invalid_grant", error_description: "redirect_uri does not match" };
  }
  if (!verifyPkceS256(input.codeVerifier, spent.codeChallenge)) {
    return { error: "invalid_grant", error_description: "code_verifier does not match" };
  }
  if (spent.resource && input.resource && spent.resource !== input.resource) {
    return { error: "invalid_grant", error_description: "resource does not match" };
  }
  const connection = await usableConnection(spent.connectionId, input.clientId);
  if (!connection) {
    return { error: "invalid_grant", error_description: "authorization is no longer valid" };
  }
  return issueTokens(connection.id, connection.scopes);
}

export async function refreshAccessToken(input: {
  refreshToken: string;
  clientId: string;
}): Promise<TokenResponse | TokenError> {
  // Rotation: the presented refresh token is retired in the same statement that accepts it.
  const [spent] = await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(oauthTokens.refreshTokenHash, hashSecret(input.refreshToken)),
        isNull(oauthTokens.revokedAt),
        gt(oauthTokens.refreshExpiresAt, new Date()),
      ),
    )
    .returning({ connectionId: oauthTokens.connectionId });
  if (!spent)
    return { error: "invalid_grant", error_description: "refresh token is invalid or expired" };

  const connection = await usableConnection(spent.connectionId, input.clientId);
  if (!connection) {
    return { error: "invalid_grant", error_description: "authorization is no longer valid" };
  }
  return issueTokens(connection.id, connection.scopes);
}

export type VerifiedAccessToken = {
  userId: string;
  connectionId: string;
  clientId: string;
  grant: Scope[];
  expiresAt: Date;
  user: { name: string | null; image: string | null; characterId: number | null };
};

const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000;

/** The connection behind a live access token, or null. Never trusts anything but the hash. */
export async function verifyAccessToken(token: string): Promise<VerifiedAccessToken | null> {
  const now = new Date();
  const [row] = await db
    .select({
      connectionId: oauthConnections.id,
      userId: oauthConnections.userId,
      clientId: oauthConnections.clientId,
      grant: oauthConnections.scopes,
      lastUsedAt: oauthConnections.lastUsedAt,
      expiresAt: oauthTokens.accessExpiresAt,
      userName: users.name,
      userImage: users.image,
      characterId: users.characterId,
    })
    .from(oauthTokens)
    .innerJoin(oauthConnections, eq(oauthConnections.id, oauthTokens.connectionId))
    .innerJoin(users, eq(users.id, oauthConnections.userId))
    .where(
      and(
        eq(oauthTokens.accessTokenHash, hashSecret(token)),
        isNull(oauthTokens.revokedAt),
        gt(oauthTokens.accessExpiresAt, now),
        isNull(oauthConnections.revokedAt),
      ),
    )
    .limit(1);
  if (!row) return null;

  // "Last used" for the profile page, written at most every few minutes rather than per call.
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
    await db
      .update(oauthConnections)
      .set({ lastUsedAt: now })
      .where(eq(oauthConnections.id, row.connectionId));
  }
  return {
    userId: row.userId,
    connectionId: row.connectionId,
    clientId: row.clientId,
    grant: row.grant,
    expiresAt: row.expiresAt,
    user: { name: row.userName, image: row.userImage, characterId: row.characterId },
  };
}

/** RFC 7009: revoke the token pair either half of it belongs to. Unknown tokens are not an error. */
export async function revokeToken(token: string) {
  const hash = hashSecret(token);
  await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        isNull(oauthTokens.revokedAt),
        or(eq(oauthTokens.accessTokenHash, hash), eq(oauthTokens.refreshTokenHash, hash)),
      ),
    );
}

export async function listConnections(userId: string) {
  return db
    .select({
      id: oauthConnections.id,
      clientName: oauthClients.name,
      scopes: oauthConnections.scopes,
      createdAt: oauthConnections.createdAt,
      lastUsedAt: oauthConnections.lastUsedAt,
    })
    .from(oauthConnections)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthConnections.clientId))
    .where(and(eq(oauthConnections.userId, userId), isNull(oauthConnections.revokedAt)))
    .orderBy(desc(oauthConnections.createdAt));
}

/** Revokes one of the user's own connections and every token it issued. */
export async function revokeConnection(userId: string, connectionId: string): Promise<boolean> {
  const [revoked] = await db
    .update(oauthConnections)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(oauthConnections.id, connectionId),
        eq(oauthConnections.userId, userId),
        isNull(oauthConnections.revokedAt),
      ),
    )
    .returning({ id: oauthConnections.id });
  if (!revoked) return false;
  await revokeConnectionTokens(revoked.id);
  return true;
}
