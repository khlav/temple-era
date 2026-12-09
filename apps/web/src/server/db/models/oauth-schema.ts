import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTableCreator,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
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
 * - tool_call: the audit log of what each connection did.
 */

const tableCreator = pgTableCreator((name) => `oauth_${name}`);

export const oauthClients = tableCreator("client", {
  // A dynamically registered client's random id, or a Client ID Metadata Document's https URL.
  id: text("id").primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  // True when `id` is a metadata document URL: the name and redirect URIs came from that URL,
  // which the client's own domain serves, so the consent page can name the domain as verified.
  metadataDocument: boolean("metadata_document").notNull().default(false),
  // When the metadata document was last fetched; it is fetched again once stale.
  fetchedAt: timestamp("fetched_at", { withTimezone: true }),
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
    clientId: text("client_id")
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

/**
 * Every MCP tool call: who (through the connection), what, with which arguments, and whether it
 * worked. The profile page shows each connection's recent calls.
 */
export const oauthToolCalls = tableCreator(
  "tool_call",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => oauthConnections.id, { onDelete: "cascade" }),
    tool: varchar("tool", { length: 64 }).notNull(),
    arguments: jsonb("arguments"),
    ok: boolean("ok").notNull(),
    error: text("error"),
    durationMs: integer("duration_ms").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("oauth_tool_call__connection_created_idx").on(t.connectionId, t.createdAt)],
);
