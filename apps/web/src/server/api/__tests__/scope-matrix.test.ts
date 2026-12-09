import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { SCOPE, SCOPES, SCOPE_RESOURCES, can, expandScopes, type Scope } from "~/lib/scopes";

/*
 * TEMPLE-174's guards and permission matrix, read statically from the source so a new procedure or
 * v1 route is covered the moment it is written.
 *
 * Guards: a query is gated on a read level and a mutation on an edit level; every scope check goes
 * through `can`; no pre-TEMPLE-174 scope name survives in src.
 *
 * Matrix: for every gated procedure and v1 route, × every role shape that existed before
 * TEMPLE-174 (the two system roles exactly as 0001 seeds them, plus custom mixes), the new rule
 * (`can` over the migrated, expanded scopes) must allow exactly what the old rule did (the
 * procedure's old `<resource>:manage` scope was in the role). That is the proof the migration
 * changes nobody's access.
 */

const SRC = join(__dirname, "../../..");
const DRIZZLE = join(SRC, "../drizzle");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "__tests__" ? [] : sourceFiles(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

const rel = (file: string) => relative(SRC, file).replaceAll("\\", "/");
const scopeValue = (name: string): Scope => {
  const value = (SCOPE as Record<string, Scope>)[name];
  if (!value) throw new Error(`Unknown scope constant SCOPE.${name}`);
  return value;
};

type Gate = { where: string; kind: "read" | "write"; scope: Scope };

/**
 * Queries that write. They gate on edit like a mutation: a read-only grant must never reach them.
 * importAndGetRaidLogByRaidLogId re-imports the WCL report and rewrites the log, its attendees and
 * characters; it is a query only because raidlog-loader drives it with useQuery.
 */
const WRITING_QUERIES = new Set(["server/api/routers/raidlog.ts:importAndGetRaidLogByRaidLogId"]);

/** Every `name: scopedProcedure(SCOPE.X)…query|mutation` in the tRPC routers. */
function procedureGates(): Gate[] {
  const gates: Gate[] = [];
  const PROC = /^ {2}(\w+): scopedProcedure\(SCOPE\.([A-Z_]+)\)/gm;
  const NEXT_PROC =
    /^ {2}\w+: (scopedProcedure|publicProcedure|protectedProcedure|adminProcedure)\b/gm;
  for (const file of sourceFiles(join(SRC, "server/api/routers"))) {
    const source = readFileSync(file, "utf8");
    const starts = [...source.matchAll(NEXT_PROC)].map((m) => m.index);
    for (const m of source.matchAll(PROC)) {
      const end = Math.min(source.length, ...starts.filter((i) => i > m.index));
      const body = source.slice(m.index, end);
      const where = `${rel(file)}:${m[1]}`;
      const kind = WRITING_QUERIES.has(where)
        ? "write"
        : /\.query\(/.test(body)
          ? "read"
          : /\.mutation\(/.test(body)
            ? "write"
            : null;
      if (!kind) throw new Error(`${where} is neither a query nor a mutation`);
      gates.push({ where, kind, scope: scopeValue(m[2]!) });
    }
  }
  return gates;
}

/** Every `can(x, SCOPE.X)` in a v1 route handler, classified by the handler's HTTP method. */
function v1Gates(): Gate[] {
  const gates: Gate[] = [];
  const HANDLER = /export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
  for (const file of sourceFiles(join(SRC, "app/api/v1"))) {
    if (!file.endsWith("route.ts")) continue;
    const source = readFileSync(file, "utf8");
    const handlers = [...source.matchAll(HANDLER)];
    for (const m of source.matchAll(/can\([^,]+, SCOPE\.([A-Z_]+)\)/g)) {
      const method = handlers.filter((h) => h.index < m.index).at(-1)?.[1];
      if (!method) throw new Error(`${rel(file)}: scope check outside any handler`);
      gates.push({
        where: `${method} ${rel(file)}`,
        kind: method === "GET" ? "read" : "write",
        scope: scopeValue(m[1]!),
      });
    }
  }
  return gates;
}

const ALL_GATES = [...procedureGates(), ...v1Gates()];
const READ_ONLY_RESOURCE_SCOPES = new Set<Scope>(
  SCOPE_RESOURCES.filter((r) => r.edit === null).map((r) => r.read),
);

describe("scope guards", () => {
  it("finds the gates it is meant to check", () => {
    // A parse regression would otherwise pass every assertion below vacuously.
    expect(procedureGates().length).toBeGreaterThan(100);
    expect(v1Gates().length).toBeGreaterThan(30);
  });

  it("gates every read on a read level and every write on an edit level", () => {
    const wrong = ALL_GATES.filter((g) => {
      if (g.scope.endsWith(":access")) return false;
      if (g.kind === "read") return !g.scope.endsWith(":read");
      // A write may require the read level only on a resource that has no edit level (SoftRes).
      return !(g.scope.endsWith(":edit") || READ_ONLY_RESOURCE_SCOPES.has(g.scope));
    });
    expect(wrong.map((g) => `${g.where} (${g.kind}) → ${g.scope}`)).toEqual([]);
  });

  it("routes every scope check through can()", () => {
    // Form state in the role editor holds scopes in a Set; it is not an authorization check.
    const ALLOWED = new Set(["components/admin/role-editor.tsx"]);
    const raw = sourceFiles(SRC)
      .filter((f) => !rel(f).startsWith("lib/scopes.ts") && !ALLOWED.has(rel(f)))
      .flatMap((f) =>
        readFileSync(f, "utf8")
          .split("\n")
          .flatMap((line, i) =>
            /\bscopes\??\.(includes|has)\(|userScopes/.test(line) ? [`${rel(f)}:${i + 1}`] : [],
          ),
      );
    expect(raw).toEqual([]);
  });

  it("leaves no pre-TEMPLE-174 scope names in src", () => {
    // check-permissions sends the legacy aliases for one release; it names them in a comment.
    const ALLOWED = new Set(["app/api/discord/check-permissions/route.ts"]);
    const OLD =
      /\b(raidlog|raidplan|character|userpermissions|worldbuff|achievement):manage\b|softres:access|\b[A-Z]+_MANAGE\b|\bSOFTRES_ACCESS\b/;
    const stale = sourceFiles(SRC)
      .filter((f) => !ALLOWED.has(rel(f)))
      .flatMap((f) =>
        readFileSync(f, "utf8")
          .split("\n")
          .flatMap((line, i) => (OLD.test(line) ? [`${rel(f)}:${i + 1}`] : [])),
      );
    expect(stale).toEqual([]);
  });
});

// ── Permission matrix ──────────────────────────────────────────────────────────────────────────

/**
 * The scope every gate required on main before TEMPLE-174, recorded from that source and frozen.
 * Comparing against it, rather than a name derived from the gate's current scope, is what catches a
 * gate that moved to another resource. A gate added after TEMPLE-174 has no entry; the guards above
 * cover it.
 */
const BEFORE: Record<string, string[]> = JSON.parse(
  readFileSync(join(__dirname, "fixtures/scope-gates-before-temple-174.json"), "utf8"),
);

/** Each current gate paired with the scope the same gate required before TEMPLE-174. */
function gatesWithBaseline(): { gate: Gate; before: string }[] {
  const seen = new Map<string, number>();
  return ALL_GATES.flatMap((gate) => {
    const i = seen.get(gate.where) ?? 0;
    seen.set(gate.where, i + 1);
    const before = BEFORE[gate.where]?.[i];
    return before ? [{ gate, before }] : [];
  });
}

/** What 0008 turns a legacy role array into. */
function migrate(legacy: readonly string[]): Scope[] {
  return legacy.map((s) => {
    if (s === "softres:access") return SCOPE.SOFTRES_READ;
    const migrated = s.replace(/:manage$/, ":edit");
    if (!(SCOPES as readonly string[]).includes(migrated)) throw new Error(`Unmapped ${s}`);
    return migrated as Scope;
  });
}

/** The system roles exactly as drizzle/0001 seeds them. */
function seededSystemRole(name: string): string[] {
  const sql = readFileSync(join(DRIZZLE, "0001_custom_objects.sql"), "utf8");
  const array = new RegExp(`'${name}',\\s*ARRAY\\[([^\\]]*)\\]`).exec(sql)?.[1];
  if (!array) throw new Error(`System role ${name} not found in 0001`);
  return [...array.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

const LEGACY_ROLES: Record<string, string[]> = {
  "Raid Manager": seededSystemRole("Raid Manager"),
  Admin: seededSystemRole("Admin"),
  "Raid Manager + Admin": [...seededSystemRole("Raid Manager"), ...seededSystemRole("Admin")],
  "Loot Council (custom)": ["softres:access", "raidplan:manage"],
  "Officer (custom)": ["worldbuff:manage", "achievement:manage", "character:manage"],
  "Member (no roles)": [],
};

/** A user's effective scopes after TEMPLE-174, built the way resolveUserAccess builds them. */
const effective = (legacy: readonly string[]) =>
  expandScopes([SCOPE.PUBLIC_READ, ...migrate(legacy)]);

describe("permission matrix", () => {
  it("seeds the system roles the matrix assumes", () => {
    expect(LEGACY_ROLES["Raid Manager"]).toEqual([
      "raidlog:manage",
      "raidplan:manage",
      "character:manage",
      "softres:access",
      "templar:access",
      "api-token:access",
    ]);
    expect(LEGACY_ROLES.Admin).toEqual(["userpermissions:manage"]);
  });

  it("still finds every gate the pre-TEMPLE-174 baseline records", () => {
    // Otherwise a renamed or unparsed gate would silently drop out of the comparison below.
    const found = new Set(gatesWithBaseline().map(({ gate, before }) => `${gate.where}|${before}`));
    const missing = Object.entries(BEFORE).flatMap(([where, scopes]) =>
      scopes.filter((s) => !found.has(`${where}|${s}`)).map((s) => `${where} → ${s}`),
    );
    expect(missing).toEqual([]);
  });

  it.each(Object.entries(LEGACY_ROLES))(
    "%s keeps exactly its pre-TEMPLE-174 access on every gate",
    (_role, legacy) => {
      const scopes = effective(legacy);
      const changed = gatesWithBaseline().filter(
        ({ gate, before }) => legacy.includes(before) !== can(scopes, gate.scope),
      );
      expect(
        changed.map(({ gate, before }) => `${gate.where}: was ${before}, now ${gate.scope}`),
      ).toEqual([]);
    },
  );

  it("gives Raid Manager every raid-log, raid-plan, character and SoftRes gate and nothing else", () => {
    const scopes = effective(LEGACY_ROLES["Raid Manager"]!);
    const granted = new Set([
      "raidlog",
      "raidplan",
      "character",
      "softres",
      "templar",
      "api-token",
    ]);
    for (const g of ALL_GATES) {
      expect([g.where, can(scopes, g.scope)]).toEqual([
        g.where,
        granted.has(g.scope.split(":")[0]!),
      ]);
    }
  });

  it("lets a read-only role through every read of its resource and no write", () => {
    const scopes = expandScopes([SCOPE.PUBLIC_READ, SCOPE.RAIDPLAN_READ]);
    for (const g of ALL_GATES) {
      const expected = g.scope === SCOPE.RAIDPLAN_READ;
      expect([g.where, can(scopes, g.scope)]).toEqual([g.where, expected]);
      if (g.kind === "write") expect([g.where, can(scopes, g.scope)]).toEqual([g.where, false]);
    }
    // And the resource really has reads to grant.
    expect(ALL_GATES.some((g) => g.scope === SCOPE.RAIDPLAN_READ)).toBe(true);
  });
});
