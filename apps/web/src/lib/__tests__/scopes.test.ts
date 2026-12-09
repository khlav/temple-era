import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CAPABILITY_SCOPES,
  IMPLIED_SCOPES,
  SCOPE,
  SCOPES,
  SCOPE_RESOURCES,
  can,
  describeScope,
  expandScopes,
  normalizeRoleScopes,
  type Scope,
} from "~/lib/scopes";

describe("expandScopes", () => {
  it("adds read for every edit", () => {
    expect(expandScopes([SCOPE.RAIDPLAN_EDIT])).toEqual([SCOPE.RAIDPLAN_EDIT, SCOPE.RAIDPLAN_READ]);
  });

  it("does not turn read into edit", () => {
    expect(expandScopes([SCOPE.RAIDPLAN_READ])).toEqual([SCOPE.RAIDPLAN_READ]);
  });

  it("unions across roles without duplicates, in SCOPES order", () => {
    expect(
      expandScopes([
        SCOPE.WORLDBUFF_EDIT,
        SCOPE.RAIDPLAN_READ,
        SCOPE.RAIDPLAN_EDIT,
        SCOPE.TEMPLAR_ACCESS,
      ]),
    ).toEqual([
      SCOPE.RAIDPLAN_EDIT,
      SCOPE.TEMPLAR_ACCESS,
      SCOPE.WORLDBUFF_EDIT,
      SCOPE.RAIDPLAN_READ,
      SCOPE.WORLDBUFF_READ,
    ]);
  });

  it("implies nothing for capability gates or read-only resources", () => {
    for (const scope of [SCOPE.TEMPLAR_ACCESS, SCOPE.API_TOKEN_ACCESS, SCOPE.SOFTRES_READ]) {
      expect(expandScopes([scope])).toEqual([scope]);
    }
  });
});

describe("can", () => {
  it("lets an editor read", () => {
    expect(can([SCOPE.RAIDLOG_EDIT], SCOPE.RAIDLOG_READ)).toBe(true);
    expect(can({ scopes: [SCOPE.RAIDLOG_EDIT] }, SCOPE.RAIDLOG_READ)).toBe(true);
  });

  it("does not let a reader edit", () => {
    expect(can([SCOPE.RAIDLOG_READ], SCOPE.RAIDLOG_EDIT)).toBe(false);
  });

  it("does not cross resources", () => {
    expect(can([SCOPE.RAIDPLAN_EDIT], SCOPE.RAIDLOG_READ)).toBe(false);
  });

  it("treats a missing holder or scope list as holding nothing", () => {
    expect(can(null, SCOPE.PUBLIC_READ)).toBe(false);
    expect(can(undefined, SCOPE.PUBLIC_READ)).toBe(false);
    expect(can({ scopes: null }, SCOPE.PUBLIC_READ)).toBe(false);
    expect(can({}, SCOPE.PUBLIC_READ)).toBe(false);
  });
});

describe("normalizeRoleScopes", () => {
  it("drops a read its edit already implies, and public:read", () => {
    expect(
      normalizeRoleScopes([
        SCOPE.PUBLIC_READ,
        SCOPE.RAIDPLAN_READ,
        SCOPE.RAIDPLAN_EDIT,
        SCOPE.SOFTRES_READ,
      ]),
    ).toEqual([SCOPE.RAIDPLAN_EDIT, SCOPE.SOFTRES_READ]);
  });

  it("keeps a read-only grant", () => {
    expect(normalizeRoleScopes([SCOPE.RAIDLOG_READ])).toEqual([SCOPE.RAIDLOG_READ]);
  });
});

describe("the scope model", () => {
  it("places every scope exactly once: public:read, a resource level, or a capability", () => {
    const placed: Scope[] = [
      SCOPE.PUBLIC_READ,
      ...SCOPE_RESOURCES.flatMap((r) => (r.edit ? [r.read, r.edit] : [r.read])),
      ...CAPABILITY_SCOPES.map((c) => c.scope),
    ];
    expect([...placed].sort()).toEqual([...SCOPES].sort());
    expect(new Set(placed).size).toBe(placed.length);
  });

  it("names every read and edit scope after its resource", () => {
    for (const r of SCOPE_RESOURCES) {
      expect(r.read).toBe(`${r.key}:read`);
      if (r.edit) expect(r.edit).toBe(`${r.key}:edit`);
    }
  });

  it("implies exactly edit → read and nothing else", () => {
    for (const [scope, implied] of Object.entries(IMPLIED_SCOPES)) {
      expect(scope).toMatch(/:edit$/);
      expect(implied).toEqual([scope.replace(/:edit$/, ":read")]);
    }
  });

  it("describes every scope", () => {
    for (const scope of SCOPES) expect(describeScope(scope)).not.toBe("");
  });
});

/*
 * SCOPES is the Postgres `scope` enum's member order (drizzle's pgEnum). Replay the migrations that
 * shape the enum — the baseline CREATE TYPE, then 0008's renames and appends — and require the
 * result to equal SCOPES, so the tuple can't drift from what the database actually holds.
 */
describe("SCOPES matches the enum the migrations build", () => {
  const drizzle = join(__dirname, "../../../drizzle");

  it("in members and order", () => {
    const baseline = readFileSync(join(drizzle, "0000_baseline.sql"), "utf8");
    const created = /CREATE TYPE "public"\."scope" AS ENUM\(([^)]*)\)/.exec(baseline)?.[1];
    expect(created).toBeDefined();
    let members = [...created!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);

    const readEdit = readFileSync(join(drizzle, "0008_read_edit_scopes.sql"), "utf8");
    for (const [, from, to] of readEdit.matchAll(/\['([^']+)', '([^']+)'\]/g)) {
      members = members.map((m) => (m === from ? to! : m));
    }
    // Appends: 0008's, then every later migration's, in journal (file name) order.
    const later = readdirSync(drizzle)
      .filter((f) => /^\d{4}_.*\.sql$/.test(f) && f >= "0008")
      .sort();
    for (const file of later) {
      const text = readFileSync(join(drizzle, file), "utf8");
      for (const [, added] of text.matchAll(/ADD VALUE IF NOT EXISTS '([^']+)'/g)) {
        members.push(added!);
      }
    }

    expect(members).toEqual([...SCOPES]);
  });
});
