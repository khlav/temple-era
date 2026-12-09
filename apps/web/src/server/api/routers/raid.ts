import { z } from "zod";
import { createTRPCRouter, publicProcedure, scopedProcedure } from "~/server/api/trpc";
import { raidLogs, raids, raidBenchMap, users } from "~/server/db/schema";
import { EmptyRaid, type Raid, type RaidParticipantCollection } from "~/server/api/interfaces/raid";
import { eq, inArray } from "drizzle-orm";
import type { db } from "~/server/db";
import type { Session } from "next-auth";
import { SCOPE } from "~/lib/scopes";
import { runPostRaidCreationSignupLinking } from "~/server/services/raid-signup-link-matching";
import { reactivateFamiliesAfterRaid } from "~/server/services/world-buff-service";
import { publishAchievementEvaluate } from "~/server/services/achievement-evaluate-publish";
import { invalidateAttendanceByZoneCache } from "~/server/services/raid-attendance-by-zone";

type DB = typeof db;

const isEmptyObj = (obj: object) => {
  for (const i in obj) return false;
  return true;
};

const updateRaidLogRaidIds = async (db: DB, session: Session, raidId: number, raidData: Raid) => {
  if ((raidData.raidLogIds?.length ?? 0) > 0) {
    return db
      .update(raidLogs)
      .set({ raidId: raidId, createdById: session.user.id })
      .where(inArray(raidLogs.raidLogId, raidData.raidLogIds ?? []))
      .returning({ raidLogId: raidLogs.raidLogId });
  }
  return undefined;
};

const updateRaidBench = async (db: DB, session: Session, raidId: number, raidData: Raid) => {
  const benchDeleteResult = await db
    .delete(raidBenchMap)
    .where(eq(raidBenchMap.raidId, raidId))
    .returning({
      raidId: raidBenchMap.raidId,
      characterId: raidBenchMap.characterId,
    });

  let benchInsertResult = undefined;
  if (!isEmptyObj(raidData.bench)) {
    benchInsertResult = await db
      .insert(raidBenchMap)
      .values(
        Object.values(raidData.bench ?? {}).map((character) => ({
          raidId: raidId,
          characterId: character.characterId,
          createdById: session.user.id,
        })),
      )
      .returning({
        raidId: raidBenchMap.raidId,
        characterId: raidBenchMap.characterId,
      });

    // A benched character still showed up for raid night — clears a world-buff "marked
    // inactive" flag the same as attending would. `raidData.date` is date-only (no time), so
    // noon UTC per this codebase's established convention for date-only fields (avoids an
    // Eastern-time day-shift on the comparison against `markedInactiveAt`).
    await reactivateFamiliesAfterRaid({
      characterIds: benchInsertResult.map((b) => b.characterId),
      raidDate: new Date(`${raidData.date}T12:00:00Z`),
      actingUserId: session.user.id,
    });
  }
  return {
    benchDelete: benchDeleteResult,
    benchInsert: benchInsertResult,
  };
};

export const raid = createTRPCRouter({
  getRaids: publicProcedure
    // Optional: the site loads every raid; the MCP list_raids tool asks for only the newest few.
    .input(z.object({ limit: z.number().int().min(1).max(500) }).optional())
    .query(async ({ ctx, input }) => {
      const raids = await ctx.db.query.raids.findMany({
        orderBy: (raids, { desc }) => [desc(raids.date)],
        limit: input?.limit,
        columns: {
          createdById: false,
          updatedById: false,
          createdAt: false,
          updatedAt: false,
        },
        with: {
          creator: {
            columns: {
              name: true,
              image: true,
            },
          },
          raidLogs: {
            columns: {
              raidLogId: true,
            },
          },
        },
      });
      const raidsWithRaidLogIds = raids.map(
        (r) =>
          ({
            ...r,
            raidLogs: undefined,
            raidLogIds: r.raidLogs.map((rl) => rl.raidLogId),
            bench: {},
          }) as Raid,
      );
      return raidsWithRaidLogIds ?? null;
    }),

  getRaidById: publicProcedure.input(z.number()).query(async ({ ctx, input }) => {
    const initialRaidResult = await ctx.db
      .select({
        raidId: raids.raidId,
        name: raids.name,
        date: raids.date,
        zone: raids.zone,
        attendanceWeight: raids.attendanceWeight,
        creator: {
          name: users.name,
          image: users.image,
        },
      })
      .from(raids)
      .leftJoin(users, eq(users.id, raids.createdById))
      .where(eq(raids.raidId, input))
      .limit(1);

    const raidLogsResult = await ctx.db
      .select({
        raidLogId: raidLogs.raidLogId,
        kills: raidLogs.kills,
      })
      .from(raidLogs)
      .where(eq(raidLogs.raidId, input));

    const raidBenchResult = await ctx.db.query.raidBenchMap.findMany({
      columns: {
        raidId: true,
      },
      with: {
        character: {
          columns: {
            characterId: true,
            name: true,
            class: true,
            classDetail: true,
            server: true,
            slug: true,
            isPrimary: true,
            primaryCharacterId: true,
            isIgnored: true,
          },
          with: {
            primaryCharacter: {
              columns: {
                name: true,
              },
            },
          },
        },
      },
      where: eq(raidBenchMap.raidId, input),
    });

    const raidBench = raidBenchResult.reduce((acc, rel) => {
      const benched = {
        ...rel.character,
        primaryCharacterName: rel.character?.primaryCharacter?.name,
      };
      acc[benched.characterId] = benched;
      return acc;
    }, {} as RaidParticipantCollection);

    return {
      ...(initialRaidResult[0] ?? EmptyRaid()),
      raidLogIds: raidLogsResult.map((raidLog) => raidLog.raidLogId),
      kills: raidLogsResult.reduce((acc, rel) => {
        const combinedKillSet = [...acc, ...rel.kills];
        return [...new Set(combinedKillSet)];
      }, [] as string[]),
      bench: raidBench,
    } as Raid;
  }),

  insertRaid: scopedProcedure(SCOPE.RAIDLOG_EDIT)
    .input(
      z.object({
        name: z.string(),
        date: z.string(), // stored/manipulated as a string in forms, e.g. 2025-01-01
        zone: z.string(),
        attendanceWeight: z.number(),
        raidLogIds: z.array(z.string()),
        bench: z
          .record(
            z.string(),
            z.object({
              characterId: z.number(),
            }),
          )
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const session = ctx.session;
      const raidInsertResult = await ctx.db
        .insert(raids)
        .values({
          name: input.name,
          date: input.date,
          zone: input.zone,
          attendanceWeight: input.attendanceWeight,
          createdById: session.user.id,
          updatedById: session.user.id,
        })
        .returning({ raidId: raids.raidId, name: raids.name });

      const insertedRaidInfo = raidInsertResult[0];

      let raidLogUpdateResult = undefined;
      if (insertedRaidInfo?.raidId) {
        raidLogUpdateResult = updateRaidLogRaidIds(
          ctx.db,
          ctx.session,
          insertedRaidInfo.raidId,
          input as Raid,
        );
      }

      let benchDeleteResult = undefined;
      let benchInsertResult = undefined;
      if (insertedRaidInfo?.raidId && !isEmptyObj(input.bench ?? {})) {
        const { benchDelete, benchInsert } = await updateRaidBench(
          ctx.db,
          ctx.session,
          insertedRaidInfo.raidId,
          input as Raid,
        );

        benchDeleteResult = benchDelete ?? undefined;
        benchInsertResult = benchInsert ?? undefined;
      }

      if (insertedRaidInfo?.raidId) {
        // Awaited so raid_log.raid_id is actually persisted before matching reads it for
        // timing — raidLogUpdateResult itself is returned unawaited below, unchanged from
        // existing behavior. Best-effort: see runPostRaidCreationSignupLinking's own
        // comment for why this must never fail raid creation.
        await raidLogUpdateResult;
        await runPostRaidCreationSignupLinking(insertedRaidInfo.raidId);
        await publishAchievementEvaluate(insertedRaidInfo.raidId, "signup_link_resolved");
      }

      invalidateAttendanceByZoneCache({ attendee: true, bench: true });

      return {
        raid: insertedRaidInfo,
        raidLogs: raidLogUpdateResult,
        benchDelete: benchDeleteResult,
        benchInsert: benchInsertResult,
      };
    }),

  updateRaid: scopedProcedure(SCOPE.RAIDLOG_EDIT)
    .input(
      z.object({
        raidId: z.number(),
        name: z.string(),
        date: z.string(), // stored/manipulated as a string in forms, e.g. 2025-01-01
        zone: z.string(),
        attendanceWeight: z.number(),
        raidLogIds: z.array(z.string()),
        bench: z
          .record(
            z.string(),
            z.object({
              characterId: z.number(),
            }),
          )
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const session = ctx.session;
      const raidUpdateResult = await ctx.db
        .update(raids)
        .set({
          name: input.name,
          date: input.date,
          zone: input.zone,
          attendanceWeight: input.attendanceWeight,
          updatedById: session.user.id,
        })
        .where(eq(raids.raidId, input.raidId))
        .returning({ raidId: raids.raidId, name: raids.name });

      const updatedRaidInfo = raidUpdateResult[0];

      const raidLogUpdateResult = updateRaidLogRaidIds(
        ctx.db,
        ctx.session,
        input.raidId,
        input as Raid,
      );

      let benchDeleteResult = undefined;
      let benchInsertResult = undefined;
      const { benchDelete, benchInsert } = await updateRaidBench(
        ctx.db,
        ctx.session,
        input.raidId,
        input as Raid,
      );

      benchDeleteResult = benchDelete ?? undefined;
      benchInsertResult = benchInsert ?? undefined;

      await publishAchievementEvaluate(input.raidId, "bench_updated");

      invalidateAttendanceByZoneCache({ attendee: true, bench: true });

      return {
        raid: updatedRaidInfo,
        raidLogs: raidLogUpdateResult,
        benchDelete: benchDeleteResult,
        benchInsert: benchInsertResult,
      };
    }),

  delete: scopedProcedure(SCOPE.RAIDLOG_EDIT)
    .input(z.number())
    .mutation(async ({ ctx, input }) => {
      const result = await ctx.db
        .delete(raids)
        .where(eq(raids.raidId, input))
        .returning({ raidId: raids.raidId, name: raids.name });

      invalidateAttendanceByZoneCache({ attendee: true, bench: true });

      return result;
    }),

  addBenchCharacters: scopedProcedure(SCOPE.RAIDLOG_EDIT)
    .input(
      z.object({
        raidId: z.number(),
        characterIds: z.array(z.number()),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Get existing bench characters for this raid
      const existingBench = await ctx.db
        .select({ characterId: raidBenchMap.characterId })
        .from(raidBenchMap)
        .where(eq(raidBenchMap.raidId, input.raidId));

      const existingIds = new Set(existingBench.map((b) => b.characterId));

      // Filter to only NEW characters (additive only)
      const newCharacterIds = input.characterIds.filter((id) => !existingIds.has(id));

      // Insert only new bench entries. Another bench message can add the same character between
      // the read above and this insert; skipping that row keeps the rest of this message's names
      // instead of failing the whole insert on the (raid_id, character_id) key.
      if (newCharacterIds.length > 0) {
        await ctx.db
          .insert(raidBenchMap)
          .values(
            newCharacterIds.map((characterId) => ({
              raidId: input.raidId,
              characterId,
              createdById: ctx.session.user.id,
            })),
          )
          .onConflictDoNothing({ target: [raidBenchMap.raidId, raidBenchMap.characterId] });
      }

      if (newCharacterIds.length > 0) {
        await publishAchievementEvaluate(input.raidId, "bench_updated");
        invalidateAttendanceByZoneCache({ bench: true });
      }

      // Return full updated bench with character details
      return await ctx.db.query.raidBenchMap.findMany({
        where: eq(raidBenchMap.raidId, input.raidId),
        with: {
          character: {
            columns: {
              characterId: true,
              name: true,
              class: true,
              server: true,
            },
          },
        },
      });
    }),
});
