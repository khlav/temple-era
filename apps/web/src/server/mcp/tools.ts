import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { VALID_WRITE_IN_CLASSES } from "~/components/raid-planner/constants";
import { getSlotDefinitions } from "~/lib/aa-template";
import { signupsToPlanCharacters } from "~/lib/raid-plan-signup-import";
import { SCOPE, SCOPE_RESOURCES, can, type Scope } from "~/lib/scopes";
import { WORLD_BUFF_ITEMS } from "~/lib/world-buffs";
import type { OfferedLevels, ResourceLevel } from "~/lib/mcp-scopes";
import type { createCaller } from "~/server/api/root";
import {
  QUERY_SQL_DESCRIPTION,
  SQL_TOOL_SCOPE,
  canQuerySql,
  runReadOnlySql,
  sqlToolConfigured,
} from "~/server/mcp/sql-tool";

/*
 * The MCP server's tools (TEMPLE-173). Each one is a thin wrapper over an existing tRPC procedure,
 * called with a session that holds only the connection's effective scopes, so the procedure's own
 * scope gate still decides. `scope` is what the tool needs to be listed at all; mcp-tools.test.ts
 * checks it against the gate of `procedure`, so a tool can neither be listed to a connection its
 * procedure would refuse nor hidden from one it would serve.
 */

type Caller = ReturnType<typeof createCaller>;

export type McpTool = {
  name: string;
  title: string;
  description: string;
  /** The scope a connection needs for the tool to be listed and callable. */
  scope: Scope;
  /** The tRPC procedure it calls, as `router.procedure`. */
  procedure: string;
  readOnly: boolean;
  input: z.ZodObject;
  run: (caller: Caller, args: never) => Promise<unknown>;
};

const tool = <I extends z.ZodObject>(
  def: Omit<McpTool, "input" | "run"> & {
    input: I;
    run: (caller: Caller, args: z.infer<I>) => Promise<unknown>;
  },
): McpTool => def as unknown as McpTool;

const RAID_LIST_LIMIT_MAX = 100;

const worldBuffItem = z.enum(WORLD_BUFF_ITEMS);
const worldBuffState = z.enum(["ready_to_drop", "dropped"]);
const scheduledAt = z.iso
  .datetime({ offset: true })
  .describe("ISO 8601 time with its UTC offset; the guild schedules in US Eastern time");

/** Which AA set a slot edit targets: the plan's default (planId) or one encounter's own. */
const aaSlotTarget = z.object({
  planId: z.string().optional().describe("Raid plan id, for the plan's default AA"),
  encounterId: z.string().optional().describe("Encounter id, for an encounter with its own AA"),
  planCharacterId: z.string(),
});

/**
 * An encounter's own group edits only show once it stops using the plan's default groups. Turning
 * that off is what the planner does when someone edits an encounter's groups: the first time, it
 * copies the defaults in as the starting point. An encounter already on its own groups is left as
 * it is. If the edit then fails and this call made the switch, it is switched back, so a refused
 * edit leaves the encounter following the defaults as before.
 */
async function editEncounterGroups<T>(
  caller: Caller,
  encounterId: string,
  edit: () => Promise<T>,
): Promise<T> {
  const { wasUsingDefaultGroups } = await caller.raidPlan.updateEncounter({
    encounterId,
    useDefaultGroups: false,
  });
  try {
    return await edit();
  } catch (err) {
    if (wasUsingDefaultGroups) {
      await caller.raidPlan
        .updateEncounter({ encounterId, useDefaultGroups: true })
        .catch(() => {});
    }
    throw err;
  }
}

type RaidPlan = Awaited<ReturnType<Caller["raidPlan"]["getById"]>>;

/**
 * A plan's AA slots as an agent can use them: each set's slot names (from its AA template) with
 * their limits and who is in each. The plan itself carries the templates, but as markup.
 */
function describeAASlots(plan: RaidPlan) {
  const names = new Map(plan.characters.map((c) => [c.id, c.characterName]));
  const slotsOf = (
    template: string | null,
    inSet: (a: (typeof plan.aaSlotAssignments)[number]) => boolean,
  ) =>
    getSlotDefinitions(template ?? "").map((slot) => ({
      slotName: slot.name,
      maxCharacters: slot.maxCharacters ?? null,
      assigned: plan.aaSlotAssignments
        .filter((a) => inSet(a) && a.slotName.toLowerCase() === slot.name.toLowerCase())
        .map((a) => ({ planCharacterId: a.planCharacterId, name: names.get(a.planCharacterId) })),
    }));
  return {
    default: {
      planId: plan.id,
      enabled: plan.useDefaultAA,
      slots: slotsOf(plan.defaultAATemplate, (a) => !a.encounterId),
    },
    encounters: plan.encounters.map((e) =>
      e.useCustomAA
        ? {
            encounterId: e.id,
            name: e.encounterName,
            ownAA: true,
            slots: slotsOf(e.aaTemplate, (a) => a.encounterId === e.id),
          }
        : { encounterId: e.id, name: e.encounterName, ownAA: false },
    ),
  };
}

export const MCP_TOOLS: readonly McpTool[] = [
  // ── public:read ────────────────────────────────────────────────────────────────────────────
  tool({
    name: "search",
    title: "Search",
    description:
      "Find characters and raids by name (accents and case ignored). Start here to turn a name into the characterId or raidId other tools need.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "search.global",
    readOnly: true,
    input: z.object({ query: z.string().min(1).describe("Text to search for") }),
    run: (caller, { query }) => caller.search.global({ query }),
  }),
  tool({
    name: "get_character",
    title: "Get character",
    description:
      "A character's details: server, class, and its family. A family is one primary (main) character and its secondaries (alts); attendance and achievements belong to the primary.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "character.getCharacterById",
    readOnly: true,
    input: z.object({ characterId: z.number().int().describe("Warcraft Logs character id") }),
    run: (caller, { characterId }) => caller.character.getCharacterById(characterId),
  }),
  tool({
    name: "get_character_attendance",
    title: "Get character attendance",
    description:
      "A primary character's raid attendance over the last 6 completed lockout weeks (Tuesday reset), counting the whole family, as used for loot eligibility. Pass the primary's id: for an alt, look up its primary with get_character first.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "character.getPrimaryRaidAttendanceL6LockoutWk",
    readOnly: true,
    input: z.object({ characterId: z.number().int().describe("Primary character id") }),
    run: (caller, { characterId }) =>
      caller.character.getPrimaryRaidAttendanceL6LockoutWk({ characterId }),
  }),
  tool({
    name: "list_raids",
    title: "List raids",
    description:
      "Recent raids, newest first, each with its raidId (for get_raid) and Warcraft Logs report codes (for refresh_raid_log).",
    scope: SCOPE.PUBLIC_READ,
    procedure: "raid.getRaids",
    readOnly: true,
    input: z.object({
      limit: z.number().int().min(1).max(RAID_LIST_LIMIT_MAX).default(25).describe("How many"),
    }),
    run: (caller, { limit }) => caller.raid.getRaids({ limit }),
  }),
  tool({
    name: "get_raid",
    title: "Get raid",
    description: "One raid: zone, date, attendance weight, logs and attendees.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "raid.getRaidById",
    readOnly: true,
    input: z.object({ raidId: z.number().int() }),
    run: (caller, { raidId }) => caller.raid.getRaidById(raidId),
  }),
  tool({
    name: "list_scheduled_raids",
    title: "List scheduled raids",
    description: "Upcoming raids posted in Raid Helper.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "raidHelper.getScheduledEvents",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.raidHelper.getScheduledEvents({ allowableHoursPastStart: 0 }),
  }),
  tool({
    name: "list_world_buff_assignments",
    title: "List world-buff assignments",
    description: "Scheduled world-buff turn-ins that have not happened yet.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "worldBuff.listActiveAssignments",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.worldBuff.listActiveAssignments(),
  }),

  // ── resource reads ─────────────────────────────────────────────────────────────────────────
  tool({
    name: "list_raid_plans",
    title: "List raid plans",
    description: "Recent raid plans, including private ones, with the planId for get_raid_plan.",
    scope: SCOPE.RAIDPLAN_READ,
    procedure: "raidPlan.getPastPlans",
    readOnly: true,
    input: z.object({ limit: z.number().int().min(1).max(50).default(20) }),
    run: (caller, { limit }) => caller.raidPlan.getPastPlans({ currentEventIds: [], limit }),
  }),
  tool({
    name: "get_raid_plan",
    title: "Get raid plan",
    description: "A raid plan's roster, encounters, groups and assignments.",
    scope: SCOPE.RAIDPLAN_READ,
    procedure: "raidPlan.getById",
    readOnly: true,
    input: z.object({ planId: z.string().describe("Raid plan id") }),
    run: (caller, { planId }) => caller.raidPlan.getById({ planId }),
  }),
  tool({
    name: "list_aa_slots",
    title: "List a raid plan's AA slots",
    description:
      "The assignment (AA) slots a raid plan offers, read from its AA templates, with who is in each: the plan's default set and each encounter with its own AA. Use the slot names and planCharacterIds here with assign_aa_slot.",
    scope: SCOPE.RAIDPLAN_READ,
    procedure: "raidPlan.getById",
    readOnly: true,
    input: z.object({ planId: z.string().describe("Raid plan id") }),
    run: async (caller, { planId }) => describeAASlots(await caller.raidPlan.getById({ planId })),
  }),
  tool({
    name: "list_raid_templates",
    title: "List raid templates",
    description:
      "Every raid zone's plan template: its zoneId (for create_raid_plan), encounters and groups.",
    scope: SCOPE.RAIDPLAN_READ,
    procedure: "raidPlanTemplate.getAll",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.raidPlanTemplate.getAll(),
  }),
  tool({
    name: "get_raid_template",
    title: "Get raid template",
    description:
      "One zone's plan template, including its default AA template and each encounter's AA template: the slots a new plan for that zone starts with.",
    scope: SCOPE.RAIDPLAN_READ,
    procedure: "raidPlanTemplate.getByZoneId",
    readOnly: true,
    input: z.object({ zoneId: z.string().describe("Zone id, e.g. naxxramas") }),
    run: (caller, { zoneId }) => caller.raidPlanTemplate.getByZoneId({ zoneId }),
  }),
  tool({
    name: "list_world_buff_queue",
    title: "List the world-buff queue",
    description:
      "Every character's world-buff submission, one per character and item: state (ready_to_drop is waiting, dropped is done), queueType (main, alt or backup), notes, markedInactiveAt, and the scheduled turn-ins of entries still waiting. The id of an entry is the statusId the other world-buff tools take. Filter by item and state.",
    scope: SCOPE.PUBLIC_READ,
    procedure: "worldBuff.getAll",
    readOnly: true,
    input: z.object({
      item: worldBuffItem.optional(),
      state: worldBuffState.optional(),
    }),
    run: async (caller, { item, state }) =>
      (await caller.worldBuff.getAll()).filter(
        (row) => (!item || row.item === item) && (!state || row.state === state),
      ),
  }),
  tool({
    name: "list_past_world_buff_assignments",
    title: "List past world-buff assignments",
    description: "World-buff turn-ins that already happened.",
    scope: SCOPE.WORLDBUFF_READ,
    procedure: "worldBuff.listPastAssignments",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.worldBuff.listPastAssignments(),
  }),
  tool({
    name: "list_achievements",
    title: "List achievements",
    description: "Every achievement definition, including hidden and custom ones.",
    scope: SCOPE.ACHIEVEMENT_READ,
    procedure: "achievement.listAchievements",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.achievement.listAchievements(),
  }),
  tool({
    name: "list_roles",
    title: "List roles",
    description:
      "The site's permission roles and the scopes each grants (None/Read/Edit per area), including the system roles.",
    scope: SCOPE.USERPERMISSIONS_READ,
    procedure: "user.listRoles",
    readOnly: true,
    input: z.object({}),
    run: (caller) => caller.user.listRoles(),
  }),

  // ── edits ──────────────────────────────────────────────────────────────────────────────────
  tool({
    name: "refresh_raid_log",
    title: "Refresh raid log",
    description:
      "Re-import a Warcraft Logs report into Temple, updating its attendees and so everyone's attendance. Use after a log was re-uploaded or extended. Changes live data: confirm with the user first.",
    scope: SCOPE.RAIDLOG_EDIT,
    procedure: "raidLog.refreshRaidLogByRaidLogId",
    readOnly: false,
    input: z.object({ raidLogId: z.string().describe("Warcraft Logs report code") }),
    run: (caller, { raidLogId }) => caller.raidLog.refreshRaidLogByRaidLogId(raidLogId),
  }),
  tool({
    name: "set_character_family",
    title: "Set character family",
    description:
      "Make a character the primary of a family and set its secondaries (alts). Replaces the existing secondaries, so include any you want to keep (read them with get_character first). Changes live data: confirm with the user first.",
    scope: SCOPE.CHARACTER_EDIT,
    procedure: "character.updatePrimaryCharacter",
    readOnly: false,
    input: z.object({
      primaryCharacterId: z.number().int(),
      secondaryCharacterIds: z.array(z.number().int()),
    }),
    run: (caller, args) => caller.character.updatePrimaryCharacter(args),
  }),

  // ── raid plan edits (raidplan:edit) ────────────────────────────────────────────────────────
  tool({
    name: "create_raid_plan",
    title: "Create raid plan",
    description:
      "Create a raid plan for a scheduled Raid Helper event, the way the planner's import does: its signups are matched to characters and placed in their Raid Helper groups (the rest on the bench; absences left out). eventId comes from list_scheduled_raids, zoneId from list_raid_templates. With cloneFromPlanId, the new plan takes that plan's encounters, AA templates and settings, and its AA assignments are carried over for raiders who signed up again and are in a group in both plans (benched raiders' and everyone else's slots stay empty; aaSlotsCarriedForward says how many were filled). Creates a plan other raiders may see: confirm with the user first.",
    scope: SCOPE.RAIDPLAN_EDIT,
    procedure: "raidPlan.create",
    readOnly: false,
    input: z.object({
      eventId: z.string().describe("Raid Helper event id"),
      zoneId: z.string().describe("Zone id from list_raid_templates"),
      cloneFromPlanId: z.string().optional().describe("Earlier plan to copy from"),
    }),
    run: async (caller, { eventId, zoneId, cloneFromPlanId }) => {
      const details = await caller.raidHelper.getEventDetails({ eventId });
      if (!details) throw new Error(`Raid Helper event ${eventId} was not found`);
      const signups = [...details.signups.assigned, ...details.signups.unassigned].map((s) => ({
        userId: s.userId,
        discordName: s.name,
        className: s.className,
        specName: s.specName,
        partyId: s.partyId,
        slotId: s.slotId,
      }));
      const matches = signups.length
        ? await caller.raidHelper.matchSignupsToCharacters({ signups })
        : [];
      const plan = await caller.raidPlan.create({
        raidHelperEventId: eventId,
        name: details.event.displayTitle || details.event.title,
        zoneId,
        startAt: new Date(details.event.startTime * 1000),
        characters: signupsToPlanCharacters(matches, VALID_WRITE_IN_CLASSES),
        cloneFromPlanId,
      });
      // Cloning copies templates and settings only; the planner then offers this step to carry
      // AA assignments over for raiders who are coming again. Do it, as the description says.
      // The plan exists by now, so a failure here must not hide it: report it alongside the id.
      let carry: { aaSlotsCarriedForward?: number; aaCarryForwardError?: string } = {};
      if (cloneFromPlanId) {
        try {
          const carried = await caller.raidPlan.applyAACarryForward({
            sourcePlanId: cloneFromPlanId,
            targetPlanId: plan.id,
          });
          carry = { aaSlotsCarriedForward: carried.slotsCreated };
        } catch (err) {
          carry = {
            aaCarryForwardError: `The plan was created, but AA assignments were not carried over: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }
      return { planId: plan.id, signups: signups.length, ...carry };
    },
  }),
  tool({
    name: "set_raid_plan_public",
    title: "Make a raid plan public or private",
    description:
      "Make a raid plan public (anyone, signed out included, can view it) or private again. Confirm with the user first.",
    scope: SCOPE.RAIDPLAN_EDIT,
    procedure: "raidPlan.togglePublic",
    readOnly: false,
    input: z.object({ planId: z.string(), isPublic: z.boolean() }),
    run: (caller, args) => caller.raidPlan.togglePublic(args),
  }),
  tool({
    name: "move_plan_character",
    title: "Move a character in a raid plan",
    description:
      "Move a roster character to a group and position, or to the bench (group and position null). Without encounterId it changes the plan's default groups; with one, only that encounter's, which first switches the encounter to its own groups (starting from the defaults) if it was using the defaults. Groups are 1-8 and positions 1-5. If the spot is taken, use swap_plan_characters instead. planCharacterId and encounterId come from get_raid_plan.",
    scope: SCOPE.RAIDPLAN_EDIT,
    procedure: "raidPlan.moveCharacter",
    readOnly: false,
    input: z.object({
      planCharacterId: z.string(),
      group: z.number().int().min(1).max(8).nullable(),
      position: z.number().int().min(1).max(5).nullable(),
      encounterId: z.string().optional(),
    }),
    run: async (caller, { planCharacterId, group, position, encounterId }) => {
      const target = {
        planCharacterId,
        targetGroup: group === null ? null : group - 1,
        targetPosition: group === null || position === null ? null : position - 1,
      };
      if (!encounterId) return caller.raidPlan.moveCharacter(target);
      return editEncounterGroups(caller, encounterId, () =>
        caller.raidPlan.moveEncounterCharacter({ encounterId, ...target }),
      );
    },
  }),
  tool({
    name: "swap_plan_characters",
    title: "Swap two characters in a raid plan",
    description:
      "Swap two roster characters' spots: in the plan's default groups, or with encounterId only in that encounter (switching it to its own groups, starting from the defaults, if it was using them).",
    scope: SCOPE.RAIDPLAN_EDIT,
    procedure: "raidPlan.swapCharacters",
    readOnly: false,
    input: z.object({
      planCharacterIdA: z.string(),
      planCharacterIdB: z.string(),
      encounterId: z.string().optional(),
    }),
    run: async (caller, { encounterId, ...pair }) => {
      if (!encounterId) return caller.raidPlan.swapCharacters(pair);
      return editEncounterGroups(caller, encounterId, () =>
        caller.raidPlan.swapEncounterCharacters({ encounterId, ...pair }),
      );
    },
  }),
  tool({
    name: "assign_aa_slot",
    title: "Assign a character to an AA slot",
    description:
      "Put a roster character in an AA slot: with planId for the plan's default AA, or encounterId for an encounter with its own AA (list_aa_slots shows which). Slot names come from list_aa_slots.",
    scope: SCOPE.RAIDPLAN_EDIT,
    procedure: "raidPlan.assignCharacterToAASlot",
    readOnly: false,
    input: aaSlotTarget.extend({ slotName: z.string() }),
    run: (caller, { planId, ...rest }) =>
      caller.raidPlan.assignCharacterToAASlot({ raidPlanId: planId, ...rest }),
  }),
  tool({
    name: "remove_from_aa_slot",
    title: "Remove a character from an AA slot",
    description:
      "Take a roster character out of an AA slot (planId for the default AA, encounterId for an encounter's own). Without slotName, out of every slot in that set.",
    scope: SCOPE.RAIDPLAN_EDIT,
    procedure: "raidPlan.removeCharacterFromAASlot",
    readOnly: false,
    input: aaSlotTarget.extend({ slotName: z.string().optional() }),
    run: (caller, { planId, ...rest }) =>
      caller.raidPlan.removeCharacterFromAASlot({ raidPlanId: planId, ...rest }),
  }),
  tool({
    name: "schedule_world_buff",
    title: "Schedule a world-buff turn-in",
    description:
      "Book a turn-in time for a waiting queue entry (statusId from list_world_buff_queue). Refused if that entry is already dropped.",
    scope: SCOPE.WORLDBUFF_EDIT,
    procedure: "worldBuff.createAssignment",
    readOnly: false,
    input: z.object({
      statusId: z.string(),
      scheduledAt: scheduledAt,
      notes: z.string().max(2000).nullable().optional(),
    }),
    run: (caller, args) => caller.worldBuff.createAssignment(args),
  }),
  tool({
    name: "update_world_buff_assignment",
    title: "Reschedule a world-buff turn-in",
    description:
      "Change a scheduled turn-in's time or notes, or move it to another waiting entry (statusId). Only the fields given change. assignmentId comes from list_world_buff_assignments.",
    scope: SCOPE.WORLDBUFF_EDIT,
    procedure: "worldBuff.updateAssignment",
    readOnly: false,
    input: z.object({
      assignmentId: z.string(),
      statusId: z.string().optional(),
      scheduledAt: scheduledAt.optional(),
      notes: z.string().max(2000).nullable().optional(),
    }),
    run: (caller, args) => caller.worldBuff.updateAssignment(args),
  }),
  tool({
    name: "cancel_world_buff_assignment",
    title: "Cancel a world-buff turn-in",
    description:
      "Delete a scheduled turn-in. The character stays in the queue, waiting. Confirm with the user first.",
    scope: SCOPE.WORLDBUFF_EDIT,
    procedure: "worldBuff.deleteAssignment",
    readOnly: false,
    input: z.object({ assignmentId: z.string() }),
    run: (caller, args) => caller.worldBuff.deleteAssignment(args),
  }),
  tool({
    name: "set_world_buff_state",
    title: "Mark a world buff dropped or waiting",
    description:
      "Mark a queue entry dropped once the turn-in happened, or back to ready_to_drop to undo that. Marking it dropped moves its scheduled turn-ins to the past list.",
    scope: SCOPE.WORLDBUFF_EDIT,
    procedure: "worldBuff.setState",
    readOnly: false,
    input: z.object({ statusId: z.string(), state: worldBuffState }),
    run: (caller, args) => caller.worldBuff.setState(args),
  }),
  tool({
    name: "update_world_buff_entry",
    title: "Edit a world-buff queue entry",
    description:
      "Change a queue entry: queueType (main, alt or backup), notes, inactive (flags someone who has gone quiet), or item, which only switches between the two heads that grant the same buff (onyxias_head and nefarians_head). Give only the fields to change.",
    scope: SCOPE.WORLDBUFF_EDIT,
    procedure: "worldBuff.updateQueueType",
    readOnly: false,
    input: z.object({
      statusId: z.string(),
      queueType: z.enum(["main", "alt", "backup"]).optional(),
      notes: z.string().max(2000).nullable().optional(),
      inactive: z.boolean().optional(),
      item: worldBuffItem.optional(),
    }),
    // Each field is its own procedure, so this is not one transaction. Fields already at the
    // asked value are skipped, which makes a retry with the same arguments safe, and a failure
    // names the fields already saved. The head switch goes first: it is the change most likely to
    // be refused (wrong buff, or already queued for the other head), and refusing it then leaves
    // the rest untouched.
    run: async (caller, { statusId, queueType, notes, inactive, item }) => {
      const entry = async () =>
        (await caller.worldBuff.getAll()).find((row) => row.id === statusId);
      const current = await entry();
      if (!current) throw new Error("World-buff queue entry not found");
      const steps: [string, boolean, () => Promise<unknown>][] = [
        [
          "item",
          !!item && item !== current.item,
          () => caller.worldBuff.updateItem({ statusId, item: item! }),
        ],
        [
          "queueType",
          !!queueType && queueType !== current.queueType,
          () => caller.worldBuff.updateQueueType({ statusId, queueType: queueType! }),
        ],
        [
          "notes",
          notes !== undefined && notes !== current.notes,
          () => caller.worldBuff.updateNotes({ statusId, notes: notes! }),
        ],
        [
          "inactive",
          inactive !== undefined && inactive !== !!current.markedInactiveAt,
          () => caller.worldBuff.setInactive({ statusId, inactive: inactive! }),
        ],
      ];
      const saved: string[] = [];
      for (const [field, needed, apply] of steps) {
        if (!needed) continue;
        try {
          await apply();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const done = saved.length ? `${saved.join(", ")} already saved` : "nothing saved";
          throw new Error(`Could not change ${field} (${done}): ${message}`);
        }
        saved.push(field);
      }
      return (await entry()) ?? null;
    },
  }),
];

/** What an agent is told when it connects (the MCP initialize response's `instructions`). */
export const MCP_INSTRUCTIONS = [
  "Temple is a Horde guild in World of Warcraft Classic (Ashkandi). These tools read and manage its",
  "data on temple-era.com: raids, attendance, characters, raid plans, world buffs, achievements.",
  "",
  "- Ids come from search (characters, raids), list_raids, list_raid_plans and list_scheduled_raids.",
  "  Look a name up with search rather than guessing an id.",
  "- Characters form families: one primary (main) and its secondaries (alts). Attendance and",
  "  achievements belong to the primary.",
  "- Attendance counts the last 6 completed lockout weeks, resetting Tuesdays.",
  "- You only see the tools this connection was allowed. If a needed tool is missing, the user can",
  "  reconnect and grant more on temple-era.com, up to what their own role allows.",
  "- Raid plans: create_raid_plan takes an eventId (list_scheduled_raids) and a zoneId",
  "  (list_raid_templates). Roster spots and AA use planCharacterId and encounterId from",
  "  get_raid_plan; slot names come from list_aa_slots. Groups are 1-8, positions 1-5.",
  "- World buffs: list_world_buff_queue shows who is waiting for which item; its ids are the",
  "  statusId for scheduling a turn-in. Mark an entry dropped once the turn-in happened.",
  "- Tools marked destructive change live guild data. Confirm with the user before calling one.",
  "- If offered, query_sql answers reporting questions the other tools cannot, read-only. Prefer the",
  "  dedicated tools when one fits.",
].join("\n");

/**
 * Per resource, the highest level any tool needs. The consent page offers nothing above it, so a
 * user never grants an Edit that no tool could use.
 */
export const MCP_OFFERED_LEVELS: OfferedLevels = Object.fromEntries(
  SCOPE_RESOURCES.map((r) => {
    // Tool gates compared exactly: this asks which gates exist, not what anyone holds. query_sql
    // is not in MCP_TOOLS, so its gate counts when this environment has it set up.
    const used = (gate: Scope | undefined) =>
      MCP_TOOLS.some((t) => t.scope === gate) || (gate === SQL_TOOL_SCOPE && sqlToolConfigured());
    const level: ResourceLevel = r.edit && used(r.edit) ? "edit" : used(r.read) ? "read" : "none";
    return [r.key, level];
  }),
);

/** The tools a connection holding these scopes may see and call. */
export function toolsFor(scopes: readonly Scope[]): McpTool[] {
  return MCP_TOOLS.filter((t) => can(scopes, t.scope));
}

const MAX_RESULT_CHARS = 200_000;

function asText(result: unknown): string {
  const text = JSON.stringify(result, null, 1) ?? "null";
  return text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n… (truncated: result was ${text.length} characters)`
    : text;
}

export type ToolCallRecord = {
  tool: string;
  arguments: unknown;
  ok: boolean;
  error: string | null;
  durationMs: number;
};

/** Registers on `server` only the tools these scopes allow; `audit` hears about every call. */
export function registerMcpTools(
  server: McpServer,
  scopes: readonly Scope[],
  caller: Caller,
  audit: (record: ToolCallRecord) => Promise<void> = async () => {},
) {
  // Every call, whatever the tool, is timed, audited, and turned into an MCP result.
  const audited =
    (name: string, run: (args: never) => Promise<unknown>) => async (args: unknown) => {
      const started = Date.now();
      try {
        const result = await run(args as never);
        await audit({
          tool: name,
          arguments: args,
          ok: true,
          error: null,
          durationMs: Date.now() - started,
        });
        return { content: [{ type: "text" as const, text: asText(result) }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Tool failed";
        await audit({
          tool: name,
          arguments: args,
          ok: false,
          error: message,
          durationMs: Date.now() - started,
        });
        return { content: [{ type: "text" as const, text: message }], isError: true };
      }
    };

  for (const t of toolsFor(scopes)) {
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: t.description,
        inputSchema: t.input,
        annotations: {
          readOnlyHint: t.readOnly,
          destructiveHint: !t.readOnly,
          openWorldHint: false,
        },
      },
      audited(t.name, (args) => t.run(caller, args)),
    );
  }

  // Not a tRPC procedure: the database role is the gate (sql-tool.ts).
  if (canQuerySql(scopes)) {
    server.registerTool(
      "query_sql",
      {
        title: "Query reporting tables (SQL)",
        description: QUERY_SQL_DESCRIPTION,
        inputSchema: z.object({ sql: z.string().min(1).describe("One SELECT statement") }),
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      },
      audited("query_sql", ({ sql }: { sql: string }) => runReadOnlySql(sql)),
    );
  }
}
