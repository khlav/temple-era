"use client";

import * as React from "react";
import { api } from "~/trpc/react";
import {
  CAPABILITY_SCOPES,
  SCOPE_RESOURCES,
  SCOPES,
  SUPERADMIN_ROLE_ID,
  describeScope,
  normalizeRoleScopes,
  type Scope,
  type ScopeResource,
} from "~/lib/scopes";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
} from "~/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Lock, Plus, Trash2 } from "lucide-react";
import UserAvatar from "~/components/ui/user-avatar";
import { cn } from "~/lib/utils";
import { roleColorClasses, ROLE_PILL_BASE_CLASSES } from "~/lib/role-colors";

type RoleFormState = { id?: string; name: string; scopes: string[] };

type Level = "none" | "read" | "edit";

function levelOf(scopes: Set<string>, resource: ScopeResource): Level {
  if (resource.edit && scopes.has(resource.edit)) return "edit";
  if (scopes.has(resource.read)) return "read";
  return "none";
}

function RoleFormDialog({
  role,
  onSaved,
  trigger,
}: {
  role?: RoleFormState;
  onSaved: () => void;
  trigger: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState(role?.name ?? "");
  const [scopes, setScopes] = React.useState<Set<string>>(new Set(role?.scopes ?? []));

  const utils = api.useUtils();
  const createRole = api.user.createRole.useMutation({
    onSuccess: () => {
      void utils.user.listRoles.invalidate();
      onSaved();
      setOpen(false);
    },
  });
  const updateRole = api.user.updateRole.useMutation({
    onSuccess: () => {
      void utils.user.listRoles.invalidate();
      onSaved();
      setOpen(false);
    },
  });

  const toggleScope = (scope: string) => {
    setScopes((prev) => {
      const next = new Set(prev);
      if (next.has(scope)) next.delete(scope);
      else next.add(scope);
      return next;
    });
  };

  // A resource holds one level: setting it clears the other so a role never stores both.
  const setLevel = (resource: ScopeResource, level: Level) => {
    setScopes((prev) => {
      const next = new Set(prev);
      next.delete(resource.read);
      if (resource.edit) next.delete(resource.edit);
      if (level === "read") next.add(resource.read);
      if (level === "edit" && resource.edit) next.add(resource.edit);
      return next;
    });
  };

  const handleSave = () => {
    const scopeList = normalizeRoleScopes(Array.from(scopes) as Scope[]);
    if (role?.id) {
      updateRole.mutate({ id: role.id, name, scopes: scopeList });
    } else {
      createRole.mutate({ name, scopes: scopeList });
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{role?.id ? "Edit role" : "New role"}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium">Name</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Loot Council"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium">Permissions</label>
            <div className="flex flex-col gap-2 rounded-md border p-3">
              {SCOPE_RESOURCES.map((resource) => (
                <div key={resource.key} className="flex items-center justify-between gap-3 text-sm">
                  <span>{resource.label}</span>
                  <Select
                    value={levelOf(scopes, resource)}
                    onValueChange={(value) => setLevel(resource, value as Level)}
                  >
                    <SelectTrigger className="h-8 w-28">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">None</SelectItem>
                      <SelectItem value="read">Read</SelectItem>
                      {resource.edit && <SelectItem value="edit">Edit</SelectItem>}
                    </SelectContent>
                  </Select>
                </div>
              ))}
              {CAPABILITY_SCOPES.map(({ scope, label }) => (
                <label key={scope} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={scopes.has(scope)}
                    onCheckedChange={() => toggleScope(scope)}
                  />
                  <span>{label}</span>
                </label>
              ))}
              <p className="text-xs text-muted-foreground">
                Edit includes read. Public site data is readable by everyone and needs no grant.
              </p>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button
            onClick={handleSave}
            disabled={!name || createRole.isPending || updateRole.isPending}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RoleEditorActions() {
  const utils = api.useUtils();
  return (
    <RoleFormDialog
      onSaved={() => void utils.user.listRoles.invalidate()}
      trigger={
        <Button size="sm" variant="outline">
          <Plus className="mr-1 size-4" /> New role
        </Button>
      }
    />
  );
}

export function RoleEditor() {
  const { data: rolesList, isLoading } = api.user.listRoles.useQuery();
  const { data: access } = api.user.getResolvedAccess.useQuery();
  const utils = api.useUtils();
  const deleteRole = api.user.deleteRole.useMutation({
    onSuccess: () => void utils.user.listRoles.invalidate(),
  });

  // One entry per person per role, even if they hold it via multiple grants (e.g. two Discord
  // bindings + a manual grant) — just a headcount here, manage/remove individual grants from
  // the Permissions tab instead.
  const holdersByRole = new Map<
    string,
    { id: string; name: string | null; image: string | null }[]
  >();
  for (const u of access ?? []) {
    const roleIds = new Set(u.roles.map((r) => r.roleId));
    for (const roleId of roleIds) {
      const existing = holdersByRole.get(roleId) ?? [];
      existing.push({ id: u.id, name: u.name, image: u.image });
      holdersByRole.set(roleId, existing);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {isLoading && "Loading..."}
      {rolesList && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-1 text-nowrap">Name</TableHead>
              <TableHead className="w-48">Scopes</TableHead>
              <TableHead>Users</TableHead>
              <TableHead className="w-1" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rolesList.map((role) => (
              <TableRow key={role.id}>
                <TableCell className="text-nowrap font-medium">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 border-solid",
                      ROLE_PILL_BASE_CLASSES,
                      roleColorClasses(role.name),
                    )}
                  >
                    {role.isSystem && <Lock className="size-2.5" />}
                    {role.name}
                  </span>
                </TableCell>
                <TableCell className="w-48">
                  {/* Superadmin always holds every scope, so enumerating them is just noise. */}
                  {role.id === SUPERADMIN_ROLE_ID ? (
                    <span className="text-[10px] font-semibold text-muted-foreground italic">
                      All scopes
                    </span>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      {role.scopes.map((scope) => (
                        <span key={scope} className="font-mono text-[10px] text-muted-foreground">
                          {scope}
                        </span>
                      ))}
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  <div className="flex items-start gap-2">
                    <span className="w-4 shrink-0 text-sm font-medium text-muted-foreground">
                      {holdersByRole.get(role.id)?.length ?? 0}:
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {holdersByRole.get(role.id)?.map((holder) => (
                        <UserAvatar
                          key={holder.id}
                          name={holder.name ?? ""}
                          image={holder.image ?? ""}
                        />
                      ))}
                    </div>
                  </div>
                </TableCell>
                <TableCell className="flex gap-1">
                  {!role.isSystem && (
                    <>
                      <RoleFormDialog
                        role={{ id: role.id, name: role.name, scopes: role.scopes }}
                        onSaved={() => void utils.user.listRoles.invalidate()}
                        trigger={
                          <Button size="sm" variant="ghost">
                            Edit
                          </Button>
                        }
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => deleteRole.mutate({ id: role.id })}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <div className="flex flex-col gap-2">
        <h3 className="text-lg font-semibold">Scope reference</h3>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-48">Scope</TableHead>
              <TableHead>Grants</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {SCOPES.map((scope) => (
              <TableRow key={scope}>
                <TableCell className="w-48">
                  <span className="font-mono text-[10px] text-muted-foreground">{scope}</span>
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {describeScope(scope)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
