import { sql } from "drizzle-orm";
import { index, pgTableCreator, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { users } from "~/server/db/models/auth-schema";
import { scopeEnum } from "~/server/db/models/access-schema";

/*
 * OAuth 2.1 authorization server state for the MCP endpoint (TEMPLE-173).
 *
 * - client: an MCP client that registered itself (RFC 7591 dynamic registration). Public clients
 *   only: no secret, PKCE is what binds a code to the client that asked for it.
 * - connection: one user's consent to one client, with the scopes they allowed it. This is what
 *   the profile page lists and revokes. A request is served with these scopes intersected with the
 *   user's live scopes, so a role change takes effect on the next call.
 * - authorization_code / token: short-lived secrets, stored only as SHA-256 hashes.
 */

const tableCreator = pgTableCreator((name) => `oauth_${name}`);

export const oauthClients = tableCreator("client", {
  id: varchar("id", { length: 64 }).primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const oauthConnections = tableCreator(
  "connection",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: varchar("client_id", { length: 64 })
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    scopes: scopeEnum("scopes")
      .array()
      .notNull()
      .default(sql`'{}'::scope[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("oauth_connection__user_idx").on(t.userId)],
);

export const oauthAuthorizationCodes = tableCreator("authorization_code", {
  codeHash: varchar("code_hash", { length: 64 }).primaryKey(),
  connectionId: uuid("connection_id")
    .notNull()
    .references(() => oauthConnections.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: varchar("code_challenge", { length: 128 }).notNull(),
  resource: text("resource"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
});

export const oauthTokens = tableCreator(
  "token",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => oauthConnections.id, { onDelete: "cascade" }),
    accessTokenHash: varchar("access_token_hash", { length: 64 }).notNull().unique(),
    refreshTokenHash: varchar("refresh_token_hash", { length: 64 }).notNull().unique(),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }).notNull(),
    refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("oauth_token__connection_idx").on(t.connectionId)],
);
