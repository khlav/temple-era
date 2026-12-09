import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createTRPCRouter, publicProcedure, scopedProcedure } from "~/server/api/trpc";
import { raidLogs, characters, raidLogAttendeeMap } from "~/server/db/schema";
import type { db } from "~/server/db";
import { aliasedTable, eq, inArray, sql } from "drizzle-orm";
import { RaidReportQuery } from "~/server/api/wcl-queries";
import {
  GetWCLGraphQLQuery,
  RaidReportDataShaper,
  WclReportIncompleteError,
} from "~/server/api/wcl-helpers";
import type { RaidLog, RaidParticipantCollection } from "~/server/api/interfaces/raid";
import type { Session } from "next-auth";
import { convertParticipantArrayToCollection } from "~/server/api/routers/character";
import { Slugify } from "~/server/api/wcl-helpers";
import { SCOPE } from "~/lib/scopes";
import { reactivateFamiliesAfterRaid } from "~/server/services/world-buff-service";
import { publishAchievementEvaluate } from "~/server/services/achievement-evaluate-publish";
import { invalidateAttendanceByZoneCache } from "~/server/services/raid-attendance-by-zone";
import { partitionParticipants } from "~/lib/wcl-participants";
import { logger } from "~/lib/logger";
/*
  Reusable router functions
 */

type DB = typeof db;

const queryGetWclLogById = async (input: string) => {
  const query = RaidReportQuery;
  const variables = { reportID: input };

  const rawRaidReportResponse = await GetWCLGraphQLQuery(query, variables);

  return RaidReportDataShaper(await rawRaidReportResponse.json());
};

const queryGetRaidLogById = async (db: DB, input: string) => {
  const raidLogResult = await db.query.raidLogs.findFirst({
    where: eq(raidLogs.raidLogId, input),
    columns: {
      name: true,
      raidLogId: true,
      raidId: true,
      startTimeUTC: true,
      endTimeUTC: true,
      zone: true,
      kills: true,
    },
    with: {
      raidLogAttendeeMap: {
        with: {
          character: {
            columns: {
              characterId: true,
              name: true,
              class: true,
              classDetail: true,
              server: true,
              slug: true,
            },
          },
        },
      },
    },
  });

  if (raidLogResult) {
    const { name, raidLogId, raidId, startTimeUTC, endTimeUTC, zone, kills } = raidLogResult;
    const raidLogAttendeeMap = raidLogResult.raidLogAttendeeMap;

    const participants = raidLogAttendeeMap.reduce((acc, rel) => {
      const participant = rel.character;
      acc[participant.characterId] = participant;
      return acc;
    }, {} as RaidParticipantCollection);
    return {
      name: name,
      raidLogId: raidLogId,
      raidId: raidId,
      startTimeUTC: startTimeUTC,
      endTimeUTC: endTimeUTC,
      zone: zone,
      kills: kills,
      participants: participants,
    } as RaidLog;
  }
  return null;
};

/**
 * Swaps a raid log's attendee rows for `attendeeIds` as one step. Create-raid, update-raid, the
 * site's refresh, Templar's refresh-logs and the bot's pending retry can all import the same log at
 * once. Unguarded, a refresh that failed between the delete and the insert left the log with no
 * attendees, and two at once collided on the (raid_log_id, character_id) key, failing one with a
 * 500. A plain transaction is not enough under READ COMMITTED: the second DELETE cannot see the
 * first one's fresh rows, so its INSERT still collides. The advisory lock makes them take turns.
 */
export const replaceRaidLogAttendees = async (
  db: DB,
  raidLogId: string,
  attendeeIds: number[],
  createdById: string,
) => {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`raid_log_attendees:${raidLogId}`}))`,
    );
    await tx.delete(raidLogAttendeeMap).where(eq(raidLogAttendeeMap.raidLogId, raidLogId));
    // Drizzle throws on an empty values(), and a log with no boss pulls yet has no participants.
    if (attendeeIds.length > 0) {
      await tx
        .insert(raidLogAttendeeMap)
        .values(attendeeIds.map((characterId) => ({ raidLogId, characterId, createdById })));
    }
  });
};

const mutateInsertRaidLogWithAttendees = async (db: DB, session: Session, input: RaidLog) => {
  // Insert or update raid log with onConflictDoUpdate
  await db
    .insert(raidLogs)
    .values({
      // @ts-expect-error Ignore mapping issue
      raidLogId: input.raidLogId,
      name: input.name,
      raidId: input.raidId,
      kills: input.kills,
      zone: input.zone,
      startTimeUTC: input.startTimeUTC,
      endTimeUTC: input.endTimeUTC,
      createdById: session.user.id,
      updatedById: session.user.id,
    })
    .onConflictDoUpdate({
      target: [raidLogs.raidLogId],
      set: {
        name: input.name,
        kills: input.kills,
        zone: input.zone,
        startTimeUTC: input.startTimeUTC,
        endTimeUTC: input.endTimeUTC,
        // Preserve existing raidId by not including it in the update set
      },
    });

  // A player WCL couldn't name was in the group but never did anything in the log (Peazie,
  // disconnected, in the 2026-11-01 clean-up: listed for one fight with no damage, healing or
  // casts). They get no attendance, and their placeholder data never touches the characters table.
  const { resolved, unresolvedIds, attendeeIds } = partitionParticipants(
    Object.values(input.participants),
  );
  if (unresolvedIds.length > 0) {
    logger.info(
      { raidLogId: input.raidLogId, characterIds: unresolvedIds },
      "WCL listed players it couldn't name; they get no attendance",
    );
  }

  // Insert or update characters
  for (const participant of resolved) {
    await db
      .insert(characters)
      .values({
        characterId: participant.characterId,
        name: participant.name,
        class: participant.class,
        classDetail: participant.classDetail,
        server: participant.server,
        createdById: session.user.id,
        slug: Slugify(
          [participant.name, participant.server, participant.characterId.toString()].join("-"),
        ),
      })
      .onConflictDoUpdate({
        target: [characters.characterId],
        set: {
          name: participant.name,
          class: participant.class,
          // Only update classDetail if the new value is specific (not same as class)
          // or if the existing value is null.
          classDetail: sql`CASE 
            WHEN ${participant.classDetail} != ${participant.class} THEN ${participant.classDetail} 
            ELSE COALESCE(${characters.classDetail}, ${participant.classDetail}) 
          END`,
          server: participant.server,
        },
      });
  }

  await replaceRaidLogAttendees(db, input.raidLogId, attendeeIds, session.user.id);

  // A world-buff "marked inactive" flag clears itself once the family raids again.
  await reactivateFamiliesAfterRaid({
    characterIds: attendeeIds,
    raidDate: input.startTimeUTC,
    actingUserId: session.user.id,
  });

  // Only when this raid log is already linked to a raid — an import that hasn't been
  // assigned a raidId yet has nothing for achievement evaluation to scope to.
  if (input.raidId) {
    await publishAchievementEvaluate(input.raidId, "raid_log_import");
  }

  invalidateAttendanceByZoneCache({ attendee: true });
};

const inputInsertRaidLogWithAttendees = z.object({
  raidLogId: z.string().min(1),
  name: z.string().min(1),
  raidId: z.number().optional(),
  zone: z.string(),
  kills: z.array(z.string()),
  startTimeUTC: z.date(),
  endTimeUTC: z.date(),
  createdVia: z.string(),
  participants: z.record(
    z.string(),
    z.object({
      characterId: z.number(),
      name: z.string(),
      class: z.string(),
      classDetail: z.string(),
      server: z.string(),
    }),
  ),
});

/*
  Router
 */
export const raidLog = createTRPCRouter({
  getRaidLogByRaidLogId: publicProcedure
    .input(z.string())
    .query(async ({ ctx, input }) => await queryGetRaidLogById(ctx.db, input)),

  getParticipants: publicProcedure.input(z.string()).query(async ({ ctx, input }) => {
    const primaryCharacters = aliasedTable(characters, "primary_character");
    const allCharacters = await ctx.db
      .selectDistinct({
        characterId: characters.characterId,
        name: characters.name,
        class: characters.class,
        classDetail: characters.classDetail,
        server: characters.server,
        slug: characters.slug,
        isPrimary: characters.isPrimary,
        primaryCharacterId: characters.primaryCharacterId,
        primaryCharacterName: primaryCharacters.name,
      })
      .from(characters)
      .leftJoin(primaryCharacters, eq(characters.primaryCharacterId, primaryCharacters.characterId))
      .leftJoin(raidLogAttendeeMap, eq(raidLogAttendeeMap.characterId, characters.characterId))
      .where(eq(raidLogAttendeeMap.raidLogId, input));
    return convertParticipantArrayToCollection(allCharacters);
  }),

  getUniqueParticipantsFromMultipleLogs: publicProcedure
    .input(z.array(z.string()))
    .query(async ({ ctx, input }) => {
      const primaryCharacters = aliasedTable(characters, "primary_character");
      const allCharacters = await ctx.db
        .selectDistinct({
          characterId: characters.characterId,
          name: characters.name,
          class: characters.class,
          classDetail: characters.classDetail,
          server: characters.server,
          slug: characters.slug,
          isPrimary: characters.isPrimary,
          primaryCharacterId: characters.primaryCharacterId,
          primaryCharacterName: primaryCharacters.name,
        })
        .from(characters)
        .leftJoin(
          primaryCharacters,
          eq(characters.primaryCharacterId, primaryCharacters.characterId),
        )
        .leftJoin(raidLogAttendeeMap, eq(raidLogAttendeeMap.characterId, characters.characterId))
        .where(inArray(raidLogAttendeeMap.raidLogId, input));
      return convertParticipantArrayToCollection(allCharacters);
    }),

  getRaidLogs: publicProcedure.query(async ({ ctx }) => {
    const raidLogs = await ctx.db.query.raidLogs.findMany();
    return raidLogs ?? null;
  }),

  getRaidLogsByRaidId: publicProcedure.input(z.number()).query(async ({ ctx, input }) => {
    const logs = await ctx.db.select().from(raidLogs).where(eq(raidLogs.raidId, input));
    return logs ?? null;
  }),

  /*
    Admin procedures
   */
  getWclLogById: scopedProcedure(SCOPE.RAIDLOG_READ)
    .input(z.string())
    .query(async ({ input }) => await queryGetWclLogById(input)),

  // A query that WRITES (it re-imports the report and rewrites the log, attendees and characters),
  // so it gates on edit, not read: a read-only grant must never reach it. It stays a query only
  // because raidlog-loader drives it with useQuery; scope-matrix.test.ts lists it in
  // WRITING_QUERIES so the guard knows the edit gate is deliberate.
  importAndGetRaidLogByRaidLogId: scopedProcedure(SCOPE.RAIDLOG_EDIT)
    .input(z.string())
    .query(async ({ ctx, input }) => {
      // Always fetch fresh data from WCL and update database
      let wclLog;
      try {
        wclLog = await queryGetWclLogById(input);
      } catch (error) {
        // A log posted at the pull has no zone yet. Surface that as its own code so the caller can
        // tell "come back in a few minutes" apart from "this will never work", and write nothing:
        // a zoneless raid_log row would carry attendance weight 0.
        if (error instanceof WclReportIncompleteError) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: error.message,
            cause: error,
          });
        }
        throw error;
      }
      await mutateInsertRaidLogWithAttendees(ctx.db, ctx.session, wclLog);
      return await queryGetRaidLogById(ctx.db, input);
    }),

  insertRaidLogWithAttendees: scopedProcedure(SCOPE.RAIDLOG_EDIT)
    .input(inputInsertRaidLogWithAttendees)
    .mutation(async ({ ctx, input }) =>
      mutateInsertRaidLogWithAttendees(ctx.db, ctx.session, input),
    ),

  refreshRaidLogByRaidLogId: scopedProcedure(SCOPE.RAIDLOG_EDIT)
    .input(z.string())
    .mutation(async ({ ctx, input }) => {
      // Fetch fresh data from WCL API
      const wclLog = await queryGetWclLogById(input);

      // Update database with fresh data
      await mutateInsertRaidLogWithAttendees(ctx.db, ctx.session, wclLog);

      // Return updated raid log data
      return await queryGetRaidLogById(ctx.db, input);
    }),
});
