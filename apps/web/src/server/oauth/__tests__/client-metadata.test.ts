import { describe, expect, it, vi } from "vitest";
import {
  METADATA_MAX_BYTES,
  fetchClientMetadata,
  isMetadataClientId,
  isPublicAddress,
  publicOnlyLookup,
  validateMetadataDocument,
} from "~/server/oauth/client-metadata";

const ID = "https://app.example.com/oauth/client.json";
const doc = (over: Record<string, unknown> = {}) => ({
  client_id: ID,
  client_name: "Example",
  redirect_uris: ["https://app.example.com/callback"],
  token_endpoint_auth_method: "none",
  ...over,
});

describe("isMetadataClientId", () => {
  it.each([
    [ID, true],
    ["https://app.example.com/", false], // no path
    ["https://app.example.com", false],
    ["http://app.example.com/client.json", false], // not https
    ["https://u:p@app.example.com/client.json", false], // credentials
    ["https://app.example.com/client.json#x", false], // fragment
    ["https://app.example.com/a/../client.json", false], // dot segment
    ["tmcp_client_abc", false], // a registered client
  ])("%s → %s", (id, expected) => expect(isMetadataClientId(id)).toBe(expected));
});

describe("isPublicAddress", () => {
  it.each([
    ["93.184.215.14", true],
    ["2606:2800:21f:cb07:6820:80da:af6b:8b2c", true],
    ["127.0.0.1", false],
    ["10.1.2.3", false],
    ["172.20.0.1", false],
    ["192.168.1.1", false],
    ["169.254.169.254", false], // cloud metadata
    ["100.64.0.1", false],
    ["0.0.0.0", false],
    ["::1", false],
    ["fd00::1", false],
    ["fe80::1", false],
    ["::ffff:127.0.0.1", false], // mapped loopback
    ["::ffff:7f00:1", false], // the same, hex form
    ["::ffff:a9fe:a9fe", false], // mapped 169.254.169.254, hex form
    ["0:0:0:0:0:ffff:a00:1", false], // mapped 10.0.0.1, uncompressed
    ["::ffff:5db8:d70e", true], // mapped public address
    ["::7f00:1", false], // IPv4-compatible loopback
    ["2002:7f00:1::", false], // 6to4 wrapping loopback
    ["2002:5db8:d70e::1", true], // 6to4 wrapping a public address
    ["2001:0:4136:e378::1", false], // Teredo
    ["not-an-ip", false],
  ])("%s → %s", (ip, expected) => expect(isPublicAddress(ip)).toBe(expected));
});

describe("validateMetadataDocument", () => {
  it("accepts a public client's document", () => {
    expect(validateMetadataDocument(ID, doc())).toEqual({
      ok: true,
      metadata: { name: "Example", redirectUris: ["https://app.example.com/callback"] },
    });
  });

  it("names the client by its host when the document gives no name", () => {
    const result = validateMetadataDocument(ID, doc({ client_name: undefined }));
    expect(result.ok && result.metadata.name).toBe("app.example.com");
  });

  it.each([
    ["a client_id that is not its URL", doc({ client_id: "https://evil.example/x.json" })],
    ["a disallowed redirect URI", doc({ redirect_uris: ["http://evil.example/cb"] })],
    ["a confidential client", doc({ token_endpoint_auth_method: "client_secret_basic" })],
    ["an unsupported grant", doc({ grant_types: ["client_credentials"] })],
    ["no redirect URIs", doc({ redirect_uris: [] })],
    ["no code response type", doc({ response_types: ["token"] })],
  ])("rejects %s", (_, body) => expect(validateMetadataDocument(ID, body).ok).toBe(false));

  it("accepts a document that lists grant types beyond the ones Temple uses (as Claude's does)", () => {
    const body = doc({
      grant_types: [
        "authorization_code",
        "refresh_token",
        "urn:ietf:params:oauth:grant-type:jwt-bearer",
      ],
      response_types: ["code"],
    });
    expect(validateMetadataDocument(ID, body).ok).toBe(true);
  });
});

describe("fetchClientMetadata", () => {
  it("fetches and validates the document", async () => {
    const get = vi.fn(async () => ({ status: 200, body: JSON.stringify(doc()) }));
    expect((await fetchClientMetadata(ID, { get })).ok).toBe(true);
    expect(get).toHaveBeenCalledWith(new URL(ID));
  });

  it("refuses a private IP-literal host without fetching", async () => {
    const get = vi.fn();
    const result = await fetchClientMetadata("https://127.0.0.1/client.json", { get });
    expect(result.ok).toBe(false);
    expect(get).not.toHaveBeenCalled();
  });

  it.each([
    ["a redirect", { status: 302, body: "" }],
    ["an error status", { status: 404, body: "" }],
    ["an oversized body", { status: 200, body: null }],
    ["non-JSON", { status: 200, body: "<html>" }],
  ])("refuses %s", async (_, response) => {
    const result = await fetchClientMetadata(ID, { get: async () => response });
    expect(result.ok).toBe(false);
  });

  it("reports a failed fetch instead of throwing", async () => {
    const result = await fetchClientMetadata(ID, {
      get: async () => {
        throw new Error("refusing non-public address");
      },
    });
    expect(result).toMatchObject({ ok: false });
  });

  it("caps documents at a small size", () =>
    expect(METADATA_MAX_BYTES).toBeLessThanOrEqual(64 * 1024));
});

describe("publicOnlyLookup", () => {
  it("refuses a host that resolves to loopback", async () => {
    const err = await new Promise<Error | null>((resolve) =>
      publicOnlyLookup("localhost", {}, (e) => resolve(e)),
    );
    expect(err?.message).toMatch(/non-public/);
  });
});
