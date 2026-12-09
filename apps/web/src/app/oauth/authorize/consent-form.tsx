"use client";

import { useState, useTransition } from "react";
import { Button } from "~/components/ui/button";
import { DiscordIcon } from "~/components/ui/discord-icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import type { ResourceLevel } from "~/lib/mcp-scopes";
import type { AuthorizeParams } from "~/server/oauth/authorize-request";
import { approveAuthorizationAction, denyAuthorization, signInForAuthorize } from "./actions";

export function SignInPrompt({ returnTo }: { returnTo: string }) {
  const [pending, start] = useTransition();
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Sign in with the same Discord account you use on Temple.
      </p>
      <Button disabled={pending} onClick={() => start(() => signInForAuthorize(returnTo))}>
        <DiscordIcon className="mr-2 h-4 w-4" />
        Sign in with Discord
      </Button>
    </>
  );
}

type ResourceOption = {
  key: string;
  label: string;
  readDescription: string;
  editDescription: string | null;
  max: ResourceLevel;
};

export function ConsentForm({
  clientName,
  verifiedDomain,
  redirectHost,
  userName,
  params,
  resources,
  initial,
}: {
  clientName: string;
  verifiedDomain: string | null;
  redirectHost: string;
  userName: string;
  params: AuthorizeParams;
  resources: ResourceOption[];
  initial: Record<string, ResourceLevel>;
}) {
  const [levels, setLevels] = useState(initial);
  const [pending, start] = useTransition();

  return (
    <>
      <p className="text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{clientName}</span> wants to act on Temple as{" "}
        <span className="font-medium text-foreground">{userName}</span>. Choose what it may do. It
        can never do more than you can, and you can disconnect it from your profile at any time.
      </p>
      <p className="text-xs text-muted-foreground">
        {verifiedDomain ? (
          <>
            Verified: this app is published by{" "}
            <span className="font-medium text-foreground">{verifiedDomain}</span>.
          </>
        ) : (
          <>
            This app named itself; Temple cannot confirm who publishes it. Only connect it if you
            started this from an app you trust.
          </>
        )}
      </p>

      <div className="flex flex-col divide-y rounded-md border">
        <div className="flex items-center justify-between gap-4 p-3">
          <div>
            <div className="text-sm font-medium">Public data</div>
            <div className="text-xs text-muted-foreground">
              Raids, attendance, characters and anything else anyone can see on the site.
            </div>
          </div>
          <span className="w-28 text-right text-sm text-muted-foreground">Always</span>
        </div>
        {resources.map((r) => {
          const level = levels[r.key] ?? "none";
          const description =
            level === "edit" ? r.editDescription : level === "read" ? r.readDescription : null;
          return (
            <div key={r.key} className="flex items-center justify-between gap-4 p-3">
              <div>
                <div className="text-sm font-medium">{r.label}</div>
                <div className="text-xs text-muted-foreground">
                  {description ? `It may ${description}` : "No access."}
                </div>
              </div>
              <Select
                value={level}
                onValueChange={(v) =>
                  setLevels((prev) => ({ ...prev, [r.key]: v as ResourceLevel }))
                }
              >
                <SelectTrigger className="h-8 w-28" aria-label={`${r.label} access`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  <SelectItem value="read">Read</SelectItem>
                  {r.max === "edit" && r.editDescription && (
                    <SelectItem value="edit">Edit</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>
          );
        })}
      </div>

      <p className="text-xs text-muted-foreground">You will be sent back to {redirectHost}.</p>

      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() => start(() => denyAuthorization(params))}
        >
          Cancel
        </Button>
        <Button
          disabled={pending}
          onClick={() => start(() => approveAuthorizationAction(params, levels))}
        >
          Connect
        </Button>
      </div>
    </>
  );
}
