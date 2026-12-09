import { logger } from "~/lib/logger";
import { validateRegistration } from "~/server/oauth/oauth-core";
import { corsPreflight, oauthJson } from "~/server/oauth/oauth-http";
import { registerClient } from "~/server/oauth/oauth-service";

// RFC 7591 dynamic client registration, public clients only (TEMPLE-173). Registering grants
// nothing: a client only gets access once a user approves it on /oauth/authorize.
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const result = validateRegistration(body);
  if (!result.ok) return oauthJson(result.error, 400);

  const client = await registerClient(result.name, result.redirectUris);
  logger.info({ clientId: client.id, clientName: client.name }, "MCP OAuth client registered");
  return oauthJson(
    {
      client_id: client.id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

export const OPTIONS = corsPreflight;
