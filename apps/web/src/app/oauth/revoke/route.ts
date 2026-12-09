import { corsPreflight, oauthJson, readFormBody } from "~/server/oauth/oauth-http";
import { revokeToken } from "~/server/oauth/oauth-service";

// RFC 7009 token revocation (TEMPLE-173). Always 200, even for an unknown token, as the RFC asks.
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const token = (await readFormBody(request)).get("token");
  if (token) await revokeToken(token);
  return oauthJson({});
}

export const OPTIONS = corsPreflight;
