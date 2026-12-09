import { type Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { can } from "~/lib/scopes";
import { MCP_CONNECT_SCOPE, grantableResources, initialLevels } from "~/lib/mcp-scopes";
import { auth } from "~/server/auth";
import { MCP_OFFERED_LEVELS } from "~/server/mcp/tools";
import { publicOrigin } from "~/server/oauth/oauth-core";
import { validateAuthorizeRequest, type AuthorizeParams } from "~/server/oauth/authorize-request";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { ConsentForm, SignInPrompt } from "./consent-form";

export const metadata: Metadata = {
  title: "Connect an app",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

/*
 * OAuth consent for MCP clients (TEMPLE-173). Same Discord login as the rest of the site, then
 * one None / Read / Edit choice per area, capped at what the user can do themselves.
 */
export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const params: AuthorizeParams = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]),
  );
  const origin = publicOrigin(new Request("http://internal/", { headers: await headers() }));
  const validation = await validateAuthorizeRequest(params, origin);

  if (validation.kind === "redirect") redirect(validation.url);
  if (validation.kind === "fatal") {
    return (
      <Shell title="Can't connect this app">
        <p className="text-sm text-muted-foreground">{validation.message}</p>
      </Shell>
    );
  }
  const { request } = validation;

  const session = await auth();
  const returnTo = `/oauth/authorize?${new URLSearchParams(params as Record<string, string>)}`;
  if (!session?.user) {
    return (
      <Shell title={`Connect ${request.clientName} to Temple`}>
        <SignInPrompt returnTo={returnTo} />
      </Shell>
    );
  }

  if (!can(session.user, MCP_CONNECT_SCOPE)) {
    return (
      <Shell title={`Connect ${request.clientName} to Temple`}>
        <p className="text-sm text-muted-foreground">
          Connecting apps is available to raid managers and admins. Ask an officer if you need it.
        </p>
      </Shell>
    );
  }

  const resources = grantableResources(session.user.scopes, MCP_OFFERED_LEVELS).map(
    ({ resource, max }) => ({
      key: resource.key,
      label: resource.label,
      readDescription: resource.readDescription,
      editDescription: resource.editDescription,
      max,
    }),
  );

  return (
    <Shell title={`Connect ${request.clientName} to Temple`}>
      <ConsentForm
        clientName={request.clientName}
        verifiedDomain={request.verifiedDomain}
        redirectHost={new URL(request.redirectUri).host}
        userName={session.user.name ?? "you"}
        params={params}
        resources={resources}
        initial={initialLevels(request.requestedScopes, session.user.scopes, MCP_OFFERED_LEVELS)}
      />
    </Shell>
  );
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-lg px-4 py-10">
      <Card>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">{children}</CardContent>
      </Card>
    </main>
  );
}
