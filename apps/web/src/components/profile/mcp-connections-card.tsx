"use client";

import { Copy, Plug, Trash2 } from "lucide-react";
import { useSession } from "next-auth/react";
import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { useToast } from "~/hooks/use-toast";
import { MCP_CONNECT_SCOPE } from "~/lib/mcp-scopes";
import { SCOPE, SCOPE_RESOURCES, can, type Scope } from "~/lib/scopes";
import { api } from "~/trpc/react";

/** "Raid plans: Edit · Characters: Read", from a connection's stored grant. */
function describeGrant(grant: readonly Scope[]): string {
  const parts = SCOPE_RESOURCES.flatMap((r) => {
    if (r.edit && can(grant, r.edit)) return [`${r.label}: Edit`];
    if (can(grant, r.read)) return [`${r.label}: Read`];
    return [];
  });
  return parts.length ? parts.join(" · ") : "Public data only";
}

/**
 * Apps connected to Temple through MCP (TEMPLE-173). Shown to anyone who may connect an app, with
 * how to connect one; and whenever the user has connections, even if they have since lost the
 * right to connect new ones, so they can always disconnect.
 */
export function McpConnectionsCard() {
  const { toast } = useToast();
  const utils = api.useUtils();
  const { data: session } = useSession();
  const canConnect = can(session?.user?.scopes ?? [], MCP_CONNECT_SCOPE);
  const { data: connections } = api.profile.listMcpConnections.useQuery();
  // The page's own origin, so a preview deployment shows its own URL.
  const [mcpUrl, setMcpUrl] = useState<string | null>(null);
  useEffect(() => setMcpUrl(`${window.location.origin}/mcp`), []);
  const revoke = api.profile.revokeMcpConnection.useMutation({
    onSuccess: () => {
      void utils.profile.listMcpConnections.invalidate();
      toast({ title: "App disconnected" });
    },
    onError: (err) =>
      toast({ title: "Failed to disconnect", description: err.message, variant: "destructive" }),
  });

  if (!connections || (!connections.length && !canConnect)) return null;

  const copyUrl = async () => {
    if (!mcpUrl) return;
    try {
      await navigator.clipboard.writeText(mcpUrl);
      toast({ title: "Copied" });
    } catch {
      toast({ title: "Could not copy", description: mcpUrl, variant: "destructive" });
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Plug className="h-5 w-5 text-muted-foreground" />
          Connected apps
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col divide-y">
        {canConnect ? (
          <div className="flex flex-col gap-2 pb-3 text-sm">
            <p className="text-muted-foreground">
              {connections.length
                ? "To connect another AI app"
                : "No apps connected yet. To connect an AI app"}{" "}
              (Claude, or any MCP client), add this URL as a custom connector in that app. It sends
              you here to sign in and choose what it may read or edit.
            </p>
            {mcpUrl ? (
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">
                  {mcpUrl}
                </code>
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => void copyUrl()}
                  title="Copy to clipboard"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        {connections.map((c) => (
          <div key={c.id} className="flex items-center justify-between gap-4 py-3 first:pt-0">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">
                {c.clientName}
                {c.verifiedDomain ? (
                  <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                    {c.verifiedDomain}
                  </span>
                ) : null}
              </div>
              <div className="text-xs text-muted-foreground">
                {describeGrant(c.scopes.filter((s) => s !== SCOPE.PUBLIC_READ))}
              </div>
              <div className="text-xs text-muted-foreground">
                Connected {new Date(c.createdAt).toLocaleDateString()}
                {c.lastUsedAt ? ` · last used ${new Date(c.lastUsedAt).toLocaleDateString()}` : ""}
              </div>
              {c.recentCalls.length > 0 ? (
                <ul className="mt-1 text-xs text-muted-foreground">
                  {c.recentCalls.map((call, i) => (
                    <li key={i} className={call.ok ? undefined : "text-destructive"}>
                      {call.tool} · {new Date(call.createdAt).toLocaleString()}
                      {call.ok ? "" : " · failed"}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate({ connectionId: c.id })}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Disconnect
            </Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
