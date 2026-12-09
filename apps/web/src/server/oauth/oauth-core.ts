import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/*
 * The pure half of the MCP authorization server (TEMPLE-173): secrets, PKCE, redirect URIs and
 * client registration. No database here, so all of it is unit-tested directly.
 */

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour
export const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days, rotated on every use
export const AUTHORIZATION_CODE_TTL_SECONDS = 60 * 10; // 10 minutes, single use

/** The MCP endpoint's path; its absolute URL is the RFC 8707 resource identifier. */
export const MCP_PATH = "/mcp";

/** What MCP clients show as the server's name (OAuth resource metadata and MCP serverInfo). */
export const MCP_DISPLAY_NAME = "Temple-Era.com";

export type SecretKind = "access" | "refresh" | "code" | "client";
const PREFIX: Record<SecretKind, string> = {
  access: "tmcp_at_",
  refresh: "tmcp_rt_",
  code: "tmcp_ac_",
  client: "tmcp_client_",
};

/** A new random secret. The prefix makes a leaked one recognisable in logs and secret scanners. */
export function newSecret(kind: SecretKind): string {
  const bytes = kind === "client" ? 12 : 32;
  return PREFIX[kind] + randomBytes(bytes).toString("base64url");
}

/** Secrets are stored only as this hash. */
export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** RFC 7636 S256: BASE64URL(SHA256(verifier)) must equal the challenge. */
export function verifyPkceS256(verifier: string, challenge: string): boolean {
  // RFC 7636 §4.1: 43-128 characters from the unreserved set.
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const computed = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

/** A PKCE S256 challenge is 43 base64url characters. */
export function isValidCodeChallenge(challenge: string | null | undefined): challenge is string {
  return !!challenge && /^[A-Za-z0-9\-_]{43}$/.test(challenge);
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * A redirect URI a client may register: https anywhere, or http on loopback only (RFC 8252 §7.3,
 * for desktop clients that listen locally). No fragment, no credentials. Custom schemes are
 * refused: a desktop client can use loopback instead, and a custom scheme can be claimed by any app.
 */
export function isAllowedRedirectUri(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Whether a redirect URI at /authorize matches a registered one. Exact match, except that a
 * loopback URI may use any port (RFC 8252 §7.3: the client picks a free port at run time).
 */
export function redirectUriMatches(requested: string, registered: readonly string[]): boolean {
  if (registered.includes(requested)) return true;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return false;
  }
  if (req.protocol !== "http:" || !LOOPBACK_HOSTS.has(req.hostname)) return false;
  return registered.some((r) => {
    try {
      const reg = new URL(r);
      return (
        reg.protocol === "http:" &&
        reg.hostname === req.hostname &&
        reg.pathname === req.pathname &&
        reg.search === req.search
      );
    } catch {
      return false;
    }
  });
}

/**
 * Whether a client's declared grant types include the one Temple needs. Others it lists (Claude's
 * own metadata document names more) are ignored rather than refused: the token endpoint answers
 * unsupported_grant_type to them anyway, so accepting the declaration grants nothing. Omitted means
 * the RFC 7591 default, authorization_code.
 */
export function usesAuthorizationCode(client: { grant_types?: readonly string[] }): boolean {
  return !client.grant_types || client.grant_types.includes("authorization_code");
}

/** The same for response types: `code` must be among them; omitted defaults to `code`. */
export function usesCodeResponse(client: { response_types?: readonly string[] }): boolean {
  return !client.response_types || client.response_types.includes("code");
}

/** RFC 7591 registration request: only the fields this server uses, all validated. */
export const registrationRequestSchema = z.object({
  client_name: z.string().trim().min(1).max(255).optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z.string().optional(),
});

export type RegistrationError = {
  error: "invalid_redirect_uri" | "invalid_client_metadata";
  error_description: string;
};

export function validateRegistration(
  body: unknown,
): { ok: true; name: string; redirectUris: string[] } | { ok: false; error: RegistrationError } {
  const parsed = registrationRequestSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      error: { error: "invalid_client_metadata", error_description: "redirect_uris is required" },
    };
  }
  const req = parsed.data;
  const bad = req.redirect_uris.find((u) => !isAllowedRedirectUri(u));
  if (bad) {
    return {
      ok: false,
      error: {
        error: "invalid_redirect_uri",
        error_description: "redirect URIs must be https, or http on localhost",
      },
    };
  }
  if (req.token_endpoint_auth_method && req.token_endpoint_auth_method !== "none") {
    return {
      ok: false,
      error: {
        error: "invalid_client_metadata",
        error_description: "only public clients (token_endpoint_auth_method none) are supported",
      },
    };
  }
  if (!usesAuthorizationCode(req)) {
    return {
      ok: false,
      error: {
        error: "invalid_client_metadata",
        error_description: "grant_types must include authorization_code",
      },
    };
  }
  if (!usesCodeResponse(req)) {
    return {
      ok: false,
      error: {
        error: "invalid_client_metadata",
        error_description: "response_types must include code",
      },
    };
  }
  return { ok: true, name: req.client_name ?? "MCP client", redirectUris: req.redirect_uris };
}

/**
 * The origin the client reached us on. Issuer, endpoints and resource are all built from it, so a
 * preview deployment advertises itself consistently. Vercel's edge sets the forwarded headers.
 */
/**
 * A `resource` parameter (RFC 8707) in the one form it is stored and compared in: without trailing
 * slashes, so `…/mcp` and `…/mcp/` name the same resource at /authorize and /token alike.
 */
export function canonicalResource(resource: string | null | undefined): string | null {
  return resource ? resource.replace(/\/+$/, "") : null;
}

export function publicOrigin(request: Request): string {
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  if (forwardedHost) return `${forwardedProto ?? "https"}://${forwardedHost}`;
  // No proxy in front (local dev). Prefer the Host header: server components and actions build
  // a placeholder Request from headers() alone, whose URL is not the real one.
  const host = request.headers.get("host");
  const url = new URL(request.url);
  if (host) return `${forwardedProto ?? url.protocol.slice(0, -1)}://${host}`;
  return url.origin;
}
