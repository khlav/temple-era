import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { get as httpsGet } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { z } from "zod";
import { isAllowedRedirectUri } from "~/server/oauth/oauth-core";

/*
 * OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document, the MCP
 * 2025-11-25 default for client identity) (TEMPLE-173). A client may use an https URL as its
 * client_id; that URL serves a JSON document naming the client and its redirect URIs. Because the
 * client's own domain serves it, the consent page can show that domain as verified, which a
 * self-registered client's name never is.
 *
 * Fetching a URL a stranger chose is server-side request forgery waiting to happen, so the fetch
 * is fenced: https only, every address connected to must be public (checked inside the socket's
 * own DNS lookup), no redirects, a short timeout and a small size cap.
 */

export const METADATA_MAX_BYTES = 16 * 1024;
export const METADATA_TIMEOUT_MS = 5_000;
/** How long a fetched document is trusted before it is fetched again. */
export const METADATA_TTL_MS = 60 * 60 * 1000;

/** Whether a client_id is a metadata document URL (and so must be fetched, not looked up). */
export function isMetadataClientId(clientId: string): boolean {
  if (!clientId.startsWith("https://")) return false;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  // The draft requires a path component, and forbids fragments, credentials and dot segments.
  if (url.pathname === "/" || url.hash || url.username || url.password) return false;
  if (/(^|\/)\.\.?(\/|$)/.test(clientId.slice(url.origin.length))) return false;
  return url.href === clientId;
}

const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["64:ff9b::", 96],
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv6");
}

/** Whether an IP address is on the public internet (not loopback, private, link-local, ...). */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !BLOCKED.check(address, "ipv4");
  if (family === 6) {
    const h = expandIpv6(address);
    // IPv6 forms that carry an IPv4 address are judged by that address, whichever notation they
    // use (::ffff:127.0.0.1 and ::ffff:7f00:1 are the same loopback).
    const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    const zero = (from: number, to: number) => h.slice(from, to).every((x) => x === 0);
    if (zero(0, 5) && h[5] === 0xffff) return isPublicAddress(v4(h[6]!, h[7]!)); // mapped
    if (zero(0, 6)) return isPublicAddress(v4(h[6]!, h[7]!)); // compatible (and ::, ::1)
    if (h[0] === 0x2002) return isPublicAddress(v4(h[1]!, h[2]!)); // 6to4
    if (h[0] === 0x2001 && h[1] === 0) return false; // Teredo: tunnels to an unknown IPv4
    return !BLOCKED.check(address, "ipv6");
  }
  return false;
}

/** An IPv6 address as its eight 16-bit groups ("::" expanded, a trailing dotted quad folded in). */
function expandIpv6(address: string): number[] {
  let text = address.toLowerCase().split("%")[0]!;
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split("::") as [string, string | undefined];
  const parse = (s: string) => (s ? s.split(":").map((x) => parseInt(x, 16)) : []);
  const left = parse(head);
  const right = tail === undefined ? [] : parse(tail);
  const fill = tail === undefined ? [] : Array<number>(8 - left.length - right.length).fill(0);
  return [...left, ...fill, ...right];
}

const documentSchema = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).max(255).optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

export type ClientMetadata = { name: string; redirectUris: string[] };

/** Validates a fetched document against the URL it was fetched from. */
export function validateMetadataDocument(
  clientId: string,
  body: unknown,
): { ok: true; metadata: ClientMetadata } | { ok: false; reason: string } {
  const parsed = documentSchema.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "the document is not valid client metadata" };
  const doc = parsed.data;
  if (doc.client_id !== clientId) {
    return { ok: false, reason: "the document's client_id does not match its URL" };
  }
  if (doc.redirect_uris.some((u) => !isAllowedRedirectUri(u))) {
    return { ok: false, reason: "the document lists a redirect URI Temple does not allow" };
  }
  if (doc.token_endpoint_auth_method && doc.token_endpoint_auth_method !== "none") {
    return { ok: false, reason: "only public clients are supported" };
  }
  if (doc.grant_types?.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
    return { ok: false, reason: "the document asks for an unsupported grant type" };
  }
  if (doc.response_types?.some((t) => t !== "code")) {
    return { ok: false, reason: "only response_type code is supported" };
  }
  return {
    ok: true,
    metadata: { name: doc.client_name ?? new URL(clientId).host, redirectUris: doc.redirect_uris },
  };
}

/**
 * A DNS lookup for https.request that refuses any non-public address. It runs as part of the
 * connection itself, so the address checked is the address connected to: a hostile DNS server
 * cannot answer one way for a check and another for the fetch (DNS rebinding).
 */
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    const bad = addresses.find((a) => !isPublicAddress(a.address));
    if (bad || addresses.length === 0) {
      return callback(new Error(`refusing non-public address for ${hostname}`), "", 4);
    }
    if (options.all) return (callback as (e: null, a: LookupAddress[]) => void)(null, addresses);
    return callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export type MetadataGet = (url: URL) => Promise<{ status: number; body: string | null }>;

/** GET over https: no redirects, public addresses only, timeout, size cap (null body = too big). */
const guardedGet: MetadataGet = (url) =>
  new Promise((resolve, reject) => {
    const req = httpsGet(
      url,
      {
        lookup: publicOnlyLookup,
        headers: { accept: "application/json", "user-agent": "temple-era-oauth" },
        timeout: METADATA_TIMEOUT_MS,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > METADATA_MAX_BYTES) {
            req.destroy();
            resolve({ status: res.statusCode ?? 0, body: null });
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
        res.on("error", reject);
      },
    );
    // `timeout` above only fires on an idle socket; a host trickling a byte at a time would never
    // trip it. This deadline covers the whole fetch, connect to last byte.
    const deadline = setTimeout(() => req.destroy(new Error("timed out")), METADATA_TIMEOUT_MS);
    req.on("close", () => clearTimeout(deadline));
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
  });

/** Fetches and validates a client's metadata document, or explains why it could not. */
export async function fetchClientMetadata(
  clientId: string,
  deps: { get?: MetadataGet } = {},
): Promise<{ ok: true; metadata: ClientMetadata } | { ok: false; reason: string }> {
  if (!isMetadataClientId(clientId)) return { ok: false, reason: "not a metadata document URL" };
  const url = new URL(clientId);
  // An IP-literal host skips DNS, so the lookup guard never sees it: check it here.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) {
    return { ok: false, reason: "the client's address is not on the public internet" };
  }

  let response: Awaited<ReturnType<MetadataGet>>;
  try {
    response = await (deps.get ?? guardedGet)(url);
  } catch {
    return { ok: false, reason: "the client's metadata document could not be fetched" };
  }
  // 3xx included: redirects are not followed, so a moved document is not trusted.
  if (response.status < 200 || response.status >= 300) {
    return { ok: false, reason: `the client's metadata document answered ${response.status}` };
  }
  if (response.body === null) {
    return { ok: false, reason: "the client's metadata document is too large" };
  }
  let body: unknown;
  try {
    body = JSON.parse(response.body);
  } catch {
    return { ok: false, reason: "the client's metadata document is not JSON" };
  }
  return validateMetadataDocument(clientId, body);
}
