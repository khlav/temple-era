import { describe, expect, it } from "vitest";
import {
  hashSecret,
  isAllowedRedirectUri,
  isValidCodeChallenge,
  newSecret,
  publicOrigin,
  redirectUriMatches,
  validateRegistration,
  verifyPkceS256,
} from "~/server/oauth/oauth-core";

describe("publicOrigin", () => {
  const at = (headers: Record<string, string>) =>
    publicOrigin(new Request("http://internal/", { headers }));

  it("uses the proxy's forwarded host (Vercel)", () => {
    expect(at({ "x-forwarded-host": "www.temple-era.com", host: "internal" })).toBe(
      "https://www.temple-era.com",
    );
  });

  it("falls back to the Host header, not the placeholder URL, with no proxy", () => {
    expect(at({ host: "localhost:3000" })).toBe("http://localhost:3000");
  });

  it("uses the request URL when there is no Host header either", () => {
    expect(at({})).toBe("http://internal");
  });
});

describe("PKCE S256", () => {
  // RFC 7636 Appendix B.
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

  it("accepts the RFC test vector", () => {
    expect(isValidCodeChallenge(challenge)).toBe(true);
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
  });

  it("rejects a wrong or malformed verifier", () => {
    expect(verifyPkceS256(`${verifier.slice(0, -1)}x`, challenge)).toBe(false);
    expect(verifyPkceS256("short", challenge)).toBe(false);
    expect(verifyPkceS256(challenge, challenge)).toBe(false);
  });

  it("rejects a plain or malformed challenge", () => {
    expect(isValidCodeChallenge(verifier.slice(0, 20))).toBe(false);
    expect(isValidCodeChallenge(undefined)).toBe(false);
  });
});

describe("secrets", () => {
  it("are prefixed, random and stored only as a SHA-256 hash", () => {
    const a = newSecret("access");
    expect(a.startsWith("tmcp_at_")).toBe(true);
    expect(newSecret("access")).not.toBe(a);
    expect(hashSecret(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSecret(a)).not.toContain(a);
  });
});

describe("redirect URIs", () => {
  it("allows https anywhere and http on loopback only", () => {
    expect(isAllowedRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost:33418/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1:5000/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://evil.example/cb")).toBe(false);
    expect(isAllowedRedirectUri("myapp://callback")).toBe(false);
    expect(isAllowedRedirectUri("javascript:alert(1)")).toBe(false);
    expect(isAllowedRedirectUri("https://a.example/cb#frag")).toBe(false);
    expect(isAllowedRedirectUri("https://user:pw@a.example/cb")).toBe(false);
  });

  it("matches exactly, except a loopback port", () => {
    const registered = ["https://a.example/cb", "http://127.0.0.1:1234/cb"];
    expect(redirectUriMatches("https://a.example/cb", registered)).toBe(true);
    expect(redirectUriMatches("https://a.example/cb2", registered)).toBe(false);
    expect(redirectUriMatches("https://a.example/cb?x=1", registered)).toBe(false);
    expect(redirectUriMatches("http://127.0.0.1:9999/cb", registered)).toBe(true);
    expect(redirectUriMatches("http://127.0.0.1:9999/other", registered)).toBe(false);
    expect(redirectUriMatches("http://localhost:9999/cb", registered)).toBe(false);
  });
});

describe("dynamic client registration", () => {
  it("accepts a public client", () => {
    expect(
      validateRegistration({
        client_name: "Claude",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    ).toEqual({
      ok: true,
      name: "Claude",
      redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
    });
  });

  it("refuses unsafe redirect URIs, confidential clients and other grants", () => {
    expect(validateRegistration({ redirect_uris: ["http://evil.example/cb"] })).toMatchObject({
      ok: false,
      error: { error: "invalid_redirect_uri" },
    });
    expect(
      validateRegistration({
        redirect_uris: ["https://a.example/cb"],
        token_endpoint_auth_method: "client_secret_basic",
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateRegistration({
        redirect_uris: ["https://a.example/cb"],
        grant_types: ["client_credentials"],
      }),
    ).toMatchObject({ ok: false });
    expect(validateRegistration({})).toMatchObject({ ok: false });
  });

  it("accepts a client that lists extra grant and response types alongside the ones Temple uses", () => {
    expect(
      validateRegistration({
        redirect_uris: ["https://a.example/cb"],
        grant_types: ["authorization_code", "refresh_token", "client_credentials"],
        response_types: ["code", "token"],
      }),
    ).toMatchObject({ ok: true });
    expect(
      validateRegistration({ redirect_uris: ["https://a.example/cb"], response_types: ["token"] }),
    ).toMatchObject({ ok: false });
  });
});
