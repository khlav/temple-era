import { and, desc, eq, gt, isNull, lt, or } from "drizzle-orm";
import { logger } from "~/lib/logger";
import { db } from "~/server/db";
import { users } from "~/server/db/models/auth-schema";
import {
  oauthAuthorizationCodes,
  oauthClients,
  oauthConnections,
  oauthTokens,
  oauthToolCalls,
} from "~/server/db/models/oauth-schema";
import type { Scope } from "~/lib/scopes";
import { can } from "~/lib/scopes";
import { MCP_CONNECT_SCOPE } from "~/lib/mcp-scopes";
import { resolveUserAccess } from "~/server/services/access-service";
import {
  METADATA_TTL_MS,
  fetchClientMetadata,
  isMetadataClientId,
} from "~/server/oauth/client-metadata";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTHORIZATION_CODE_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  canonicalResource,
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

export type ResolvedClient = NonNullable<Awaited<ReturnType<typeof getClient>>>;

/**
 * The client behind a client_id at /authorize. A metadata document URL is fetched (again, once
 * the stored copy is stale) and stored, so the token endpoint and the profile page can rely on the
 * row; a registered client is just looked up.
 */
export async function resolveClient(
  id: string,
): Promise<{ ok: true; client: ResolvedClient } | { ok: false; reason: string }> {
  if (!isMetadataClientId(id)) {
    const client = await getClient(id);
    return client
      ? { ok: true, client }
      : { ok: false, reason: "This app is not registered with Temple." };
  }

  const stored = await getClient(id);
  if (stored?.fetchedAt && Date.now() - stored.fetchedAt.getTime() < METADATA_TTL_MS) {
    return { ok: true, client: stored };
  }
  const fetched = await fetchClientMetadata(id);
  if (!fetched.ok)
    return { ok: false, reason: `Temple could not verify this app: ${fetched.reason}.` };

  const values = {
    name: fetched.metadata.name,
    redirectUris: fetched.metadata.redirectUris,
    metadataDocument: true,
    fetchedAt: new Date(),
  };
  const [client] = await db
    .insert(oauthClients)
    .values({ id, ...values })
    .onConflictDoUpdate({ target: oauthClients.id, set: values })
    .returning();
  return { ok: true, client: client! };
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

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function issueTokens(
  connectionId: string,
  scopes: readonly Scope[],
  tx: Tx | typeof db = db,
): Promise<TokenResponse> {
  const access = newSecret("access");
  const refresh = newSecret("refresh");
  await tx.insert(oauthTokens).values({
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

/**
 * Ends a connection whose secrets were replayed. Revoking the connection, not just its current
 * tokens, matters: an exchange or refresh racing this one may insert tokens after we look, and
 * those die with the connection because every token check requires it to be live.
 */
async function revokeReplayedConnection(connectionId: string, reason: string) {
  await db
    .update(oauthConnections)
    .set({ revokedAt: new Date() })
    .where(and(eq(oauthConnections.id, connectionId), isNull(oauthConnections.revokedAt)));
  await revokeConnectionTokens(connectionId);
  logger.warn({ connectionId, reason }, "MCP connection revoked after a replayed secret");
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

/** Whether a code may be exchanged by this request, and for which connection. */
async function judgeCode(
  code: typeof oauthAuthorizationCodes.$inferSelect,
  input: { clientId: string; redirectUri: string; codeVerifier: string; resource: string | null },
): Promise<{ id: string; scopes: Scope[] } | TokenError> {
  const fail = (error_description: string): TokenError => ({
    error: "invalid_grant",
    error_description,
  });
  if (code.redirectUri !== input.redirectUri) return fail("redirect_uri does not match");
  if (!verifyPkceS256(input.codeVerifier, code.codeChallenge)) {
    return fail("code_verifier does not match");
  }
  const stored = canonicalResource(code.resource);
  const presented = canonicalResource(input.resource);
  if (stored && presented && stored !== presented) return fail("resource does not match");
  const connection = await usableConnection(code.connectionId, input.clientId);
  return connection ?? fail("authorization is no longer valid");
}

export async function exchangeAuthorizationCode(input: {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
  resource: string | null;
}): Promise<TokenResponse | TokenError> {
  const codeHash = hashSecret(input.code);

  // Everything that needs other reads is decided first. The transaction below holds a pooled
  // connection, so it must not wait on another one (usableConnection reads through the pool).
  const [row] = await db
    .select()
    .from(oauthAuthorizationCodes)
    .where(eq(oauthAuthorizationCodes.codeHash, codeHash))
    .limit(1);
  const verdict = row ? await judgeCode(row, input) : null;

  // A rejected exchange (wrong verifier, redirect_uri, ...) leaves a live code unspent, so the
  // client's corrected retry is not mistaken for a replay. That gives nothing away: the verifier is
  // 256 bits and only its hash is stored, and the code still expires in minutes.
  if (verdict && "error" in verdict && row && !row.consumedAt) return verdict;

  // Spending the code and issuing its tokens commit together: if issuing fails the code is still
  // unspent, rather than burnt with nothing to show for it.
  const outcome = await db.transaction(async (tx) => {
    const [spent] = await tx
      .update(oauthAuthorizationCodes)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(oauthAuthorizationCodes.codeHash, codeHash),
          isNull(oauthAuthorizationCodes.consumedAt),
          gt(oauthAuthorizationCodes.expiresAt, new Date()),
        ),
      )
      .returning({ connectionId: oauthAuthorizationCodes.connectionId });
    if (!spent || !verdict || "error" in verdict) return null;
    return issueTokens(verdict.id, verdict.scopes, tx);
  });

  if (!outcome) {
    // A code presented twice was probably intercepted: per OAuth 2.1 §4.1.3, revoke what it issued.
    const [reused] = await db
      .select({
        connectionId: oauthAuthorizationCodes.connectionId,
        consumedAt: oauthAuthorizationCodes.consumedAt,
      })
      .from(oauthAuthorizationCodes)
      .where(eq(oauthAuthorizationCodes.codeHash, codeHash))
      .limit(1);
    if (reused?.consumedAt)
      await revokeReplayedConnection(reused.connectionId, "authorization code");
    return {
      error: "invalid_grant",
      error_description: "authorization code is invalid or expired",
    };
  }
  return outcome;
}

export async function refreshAccessToken(input: {
  refreshToken: string;
  clientId: string;
}): Promise<TokenResponse | TokenError> {
  // Rotation: the presented refresh token is retired in the same statement that accepts it, and
  // in the same transaction that issues its replacement. If issuing fails, the old token is still
  // live, so the client's retry is a normal refresh and not mistaken for reuse.
  const refreshHash = hashSecret(input.refreshToken);

  // Decided before the transaction, which must not wait on another pooled connection.
  const [row] = await db
    .select({ connectionId: oauthTokens.connectionId })
    .from(oauthTokens)
    .where(eq(oauthTokens.refreshTokenHash, refreshHash))
    .limit(1);
  const connection = row ? await usableConnection(row.connectionId, input.clientId) : null;

  const outcome = await db.transaction(async (tx) => {
    const [spent] = await tx
      .update(oauthTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(oauthTokens.refreshTokenHash, refreshHash),
          isNull(oauthTokens.revokedAt),
          gt(oauthTokens.refreshExpiresAt, new Date()),
        ),
      )
      .returning({ connectionId: oauthTokens.connectionId });
    if (!spent) return null;
    if (!connection) {
      return {
        error: "invalid_grant",
        error_description: "authorization is no longer valid",
      } satisfies TokenError;
    }
    return issueTokens(connection.id, connection.scopes, tx);
  });
  if (!outcome) {
    // A retired refresh token presented again means one copy of it is in the wrong hands, and we
    // cannot tell which: end the connection (OAuth 2.1 §4.3.1), so the user reconnects.
    const [retired] = await db
      .select({ connectionId: oauthTokens.connectionId, revokedAt: oauthTokens.revokedAt })
      .from(oauthTokens)
      .where(eq(oauthTokens.refreshTokenHash, refreshHash))
      .limit(1);
    if (retired?.revokedAt) await revokeReplayedConnection(retired.connectionId, "refresh token");
    return { error: "invalid_grant", error_description: "refresh token is invalid or expired" };
  }
  return outcome;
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

const RECENT_CALLS_PER_CONNECTION = 5;

/** The user's live connections, each with its newest few tool calls, for the profile page. */
export async function listConnections(userId: string) {
  await pruneToolCalls().catch((err: unknown) => logger.error({ err }, "MCP audit prune failed"));
  const connections = await db
    .select({
      id: oauthConnections.id,
      clientId: oauthClients.id,
      clientName: oauthClients.name,
      metadataDocument: oauthClients.metadataDocument,
      scopes: oauthConnections.scopes,
      createdAt: oauthConnections.createdAt,
      lastUsedAt: oauthConnections.lastUsedAt,
    })
    .from(oauthConnections)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthConnections.clientId))
    .where(and(eq(oauthConnections.userId, userId), isNull(oauthConnections.revokedAt)))
    .orderBy(desc(oauthConnections.createdAt));

  // One small indexed query per connection, so a busy app cannot crowd a quiet one out.
  return Promise.all(
    connections.map(async ({ clientId, metadataDocument, ...c }) => ({
      ...c,
      verifiedDomain: metadataDocument ? new URL(clientId).host : null,
      recentCalls: await db
        .select({
          tool: oauthToolCalls.tool,
          ok: oauthToolCalls.ok,
          createdAt: oauthToolCalls.createdAt,
        })
        .from(oauthToolCalls)
        .where(eq(oauthToolCalls.connectionId, c.id))
        .orderBy(desc(oauthToolCalls.createdAt))
        .limit(RECENT_CALLS_PER_CONNECTION),
    })),
  );
}

const MAX_AUDIT_ARGUMENT_CHARS = 4_000;
/** How long tool calls are kept. */
export const AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
let lastPrunedAt = 0;

/**
 * Deletes every connection's calls older than the retention window, disconnected and idle apps
 * included, at most once an hour per server instance. There is no cron: any audited call, or a
 * visit to the profile card, is the trigger, and the table is small enough for a full scan.
 */
export async function pruneToolCalls(now = Date.now()) {
  if (now - lastPrunedAt < PRUNE_EVERY_MS) return;
  lastPrunedAt = now;
  await db
    .delete(oauthToolCalls)
    .where(lt(oauthToolCalls.createdAt, new Date(now - AUDIT_RETENTION_MS)));
}

/**
 * Records one MCP tool call in the audit log. Never throws: a failed audit write is logged, and
 * the tool call it describes has already happened either way.
 */
export async function recordToolCall(entry: {
  connectionId: string;
  tool: string;
  arguments: unknown;
  ok: boolean;
  error: string | null;
  durationMs: number;
}) {
  const json = JSON.stringify(entry.arguments ?? null);
  const args =
    json.length > MAX_AUDIT_ARGUMENT_CHARS
      ? { truncated: true, preview: json.slice(0, MAX_AUDIT_ARGUMENT_CHARS) }
      : (entry.arguments ?? null);
  try {
    await db.insert(oauthToolCalls).values({
      connectionId: entry.connectionId,
      tool: entry.tool,
      arguments: args,
      ok: entry.ok,
      error: entry.error?.slice(0, 1000) ?? null,
      durationMs: entry.durationMs,
    });
    await pruneToolCalls();
  } catch (err) {
    logger.error(
      { err, connectionId: entry.connectionId, tool: entry.tool },
      "MCP audit write failed",
    );
  }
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
