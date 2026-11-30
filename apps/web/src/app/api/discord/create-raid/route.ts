import { NextResponse } from "next/server";
import {
  CreateRaidRequestSchema,
  firstIssueMessage,
  type CreateRaidResult,
} from "@temple-era/contracts";
import { logger } from "~/lib/logger";
import { db } from "~/server/db";
import { users, accounts, raids, raidLogs, raidLogAttendeeMap } from "~/server/db/schema";
import { runPostRaidCreationSignupLinking } from "~/server/services/raid-signup-link-matching";
import { publishAchievementEvaluate } from "~/server/services/achievement-evaluate-publish";
import { invalidateAttendanceByZoneCache } from "~/server/services/raid-attendance-by-zone";
import { eq, and, sql } from "drizzle-orm";
import { env } from "~/env.js";
import { createDiscordRouteCaller } from "~/server/api/discord-trpc-caller";
import { getDefaultAttendanceWeight } from "~/lib/raid-weights";
import { getBaseUrl } from "~/lib/get-base-url";
import { getEasternDate } from "~/lib/raid-formatting";
import { compressResponse } from "~/lib/compression";
import { resolveUserAccess } from "~/server/services/access-service";
import { SCOPE } from "~/lib/scopes";
import { raidPath } from "~/lib/slug";
import { WclReportIncompleteError } from "~/server/api/wcl-helpers";

export async function POST(request: Request) {
  try {
    // 1. Verify API auth token
    const authHeader = request.headers.get("authorization");

    if (!env.TEMPLE_WEB_API_TOKEN) {
      logger.error("TEMPLE_WEB_API_TOKEN environment variable not set");
      const response = await compressResponse({ error: "Server configuration error" }, request);
      return new NextResponse(response.body, {
        status: 500,
        headers: response.headers,
      });
    }

    if (authHeader !== `Bearer ${env.TEMPLE_WEB_API_TOKEN}`) {
      logger.error(
        {
          ip: request.headers.get("x-forwarded-for"),
          userAgent: request.headers.get("user-agent"),
          timestamp: new Date().toISOString(),
        },
        "Unauthorized API access attempt",
      );
      const response = await compressResponse({ error: "Unauthorized" }, request);
      return new NextResponse(response.body, {
        status: 401,
        headers: response.headers,
      });
    }

    // 2. Validate request body
    const parsed = CreateRaidRequestSchema.safeParse(await request.json());
    if (!parsed.success) {
      const response = await compressResponse({ error: firstIssueMessage(parsed.error) }, request);
      return new NextResponse(response.body, {
        status: 400,
        headers: response.headers,
      });
    }
    const { discordUserId, wclUrl, discordMessageId } = parsed.data;

    // 3. Fetch complete user data for session
    const userResult = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        image: users.image,
        characterId: users.characterId,
      })
      .from(users)
      .innerJoin(accounts, eq(users.id, accounts.userId))
      .where(and(eq(accounts.provider, "discord"), eq(accounts.providerAccountId, discordUserId)))
      .limit(1);

    if (userResult.length === 0) {
      return await compressResponse(
        {
          success: false,
          error: "User not found or not linked to Discord account",
        },
        request,
      );
    }

    const user = userResult[0];
    if (!user) {
      return await compressResponse(
        {
          success: false,
          error: "User not found",
        },
        request,
      );
    }

    const access = await resolveUserAccess(user.id);

    if (!access.scopes.includes(SCOPE.RAIDLOG_MANAGE)) {
      return await compressResponse(
        {
          success: false,
          error: "User does not have raid manager permissions",
        },
        request,
      );
    }

    // Create tRPC caller with user session
    const caller = createDiscordRouteCaller({ ...user, ...access });

    // 4. Extract report ID from WCL URL
    // `wclUrl` is now typed `string` rather than `any`, so the capture group is correctly
    // `string | undefined` under noUncheckedIndexedAccess — hence one guard rather than two.
    const reportId = wclUrl.match(/\/reports\/([a-zA-Z0-9]{16})/)?.[1];
    if (!reportId) {
      return await compressResponse(
        {
          success: false,
          error: "Could not extract report ID from WarcraftLogs URL",
        },
        request,
      );
    }

    // The answer for a report that already belongs to a raid.
    const respondWithExistingRaid = async (raidId: number) => {
      // Use tRPC function to get full raid data
      const raid = await caller.raid.getRaidById(raidId);

      if (!raid || !raid.raidId) {
        return await compressResponse(
          {
            success: false,
            error: "Associated raid not found",
          },
          request,
        );
      }

      const baseUrl = getBaseUrl(request);
      const raidUrl = `${baseUrl}${raidPath(raid.raidId, raid.name)}`;

      // Get participant count from raidLogAttendeeMap for this specific raid log
      const participantCountResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(raidLogAttendeeMap)
        .where(eq(raidLogAttendeeMap.raidLogId, reportId));

      // `count(*)` comes back from postgres as a bigint, which the `pg` driver returns as a
      // string at runtime — `sql<number>` is only a compile-time assertion, not a cast.
      const participantCount = Number(participantCountResult[0]?.count ?? 0);
      const killCount = raid.kills?.length || 0;

      const payload: CreateRaidResult = {
        success: true,
        isNew: false,
        raidId: raid.raidId,
        raidName: raid.name,
        zone: raid.zone,
        date: raid.date,
        participantCount,
        killCount,
        raidUrl,
      };
      return await compressResponse(payload, request);
    };

    // 5. Check if raid log already exists (fast path; step 7 re-checks under a lock)
    const existingRaidLog = await db
      .select({ raidLogId: raidLogs.raidLogId, raidId: raidLogs.raidId })
      .from(raidLogs)
      .where(eq(raidLogs.raidLogId, reportId))
      .limit(1);

    const existingRaidId = existingRaidLog[0]?.raidId;
    if (existingRaidId) {
      return await respondWithExistingRaid(existingRaidId);
    }

    // 6. Import WCL log (fetches from WCL API, imports attendees)
    let raidLog;
    try {
      raidLog = await caller.raidLog.importAndGetRaidLogByRaidLogId(reportId);
    } catch (error) {
      // A log posted at the pull has no zone yet, so there is nothing to create. Say so plainly
      // instead of letting it fall through to the catch-all 500: the bot opens the thread on this
      // answer and retries, where a 500 left the raid lead with no thread and no message at all.
      const incomplete =
        error instanceof WclReportIncompleteError
          ? error
          : (error as { cause?: unknown })?.cause instanceof WclReportIncompleteError
            ? (error as { cause: WclReportIncompleteError }).cause
            : null;
      if (incomplete) {
        logger.info(
          { reportId, discordUserId },
          "Warcraft Logs report has no encounter data yet; raid not created",
        );
        const payload: CreateRaidResult = {
          success: false,
          error: "No boss data in this Warcraft Logs report yet",
          logIncomplete: true,
          ...(incomplete.title ? { reportTitle: incomplete.title } : {}),
        };
        return await compressResponse(payload, request);
      }
      throw error;
    }

    if (!raidLog) {
      return await compressResponse(
        {
          success: false,
          error: "Failed to import WarcraftLogs data",
        },
        request,
      );
    }

    // 7. Create raid entry with imported log
    let raidDate: string;
    if (raidLog.startTimeUTC) {
      raidDate = getEasternDate(raidLog.startTimeUTC);
    } else {
      raidDate = getEasternDate(new Date());
    }
    const raidZone = raidLog.zone ?? "Unknown";
    const raidName = raidLog.name ?? `Raid ${reportId}`;
    const attendanceWeight = getDefaultAttendanceWeight(raidZone);
    // Two requests for one report (the same link posted twice, a bot retry while the first request
    // is still running) both pass the check in step 5 during the WCL import. Unguarded, both
    // inserted a raid and the second re-pointed the log, orphaning the first raid with no log. So
    // the re-check, the insert and the link happen in one transaction under a lock on the report:
    // whoever comes second sees the first one's raid and returns it. All on the transaction's own
    // connection, so a waiter never needs a second pooled connection to make progress.
    const claim = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`create-raid:${reportId}`}))`);
      const [current] = await tx
        .select({ raidId: raidLogs.raidId })
        .from(raidLogs)
        .where(eq(raidLogs.raidLogId, reportId))
        .limit(1);
      if (current?.raidId) return { kind: "existing" as const, raidId: current.raidId };

      const [inserted] = await tx
        .insert(raids)
        .values({
          name: raidName,
          date: raidDate,
          zone: raidZone,
          attendanceWeight,
          createdById: user.id,
          updatedById: user.id,
        })
        .returning({ raidId: raids.raidId, name: raids.name });
      if (!inserted) throw new Error(`Raid insert for report ${reportId} returned no row`);

      // 8. Link the log to the new raid, and to the Discord message that created it
      const linked = await tx
        .update(raidLogs)
        .set({
          raidId: inserted.raidId,
          createdById: user.id,
          ...(discordMessageId && { discordMessageId }),
        })
        .where(eq(raidLogs.raidLogId, reportId))
        .returning({ raidLogId: raidLogs.raidLogId });
      // The import above wrote this row, but if it is gone now, committing would leave exactly
      // the log-less raid this transaction exists to prevent: roll back instead.
      if (linked.length === 0) {
        throw new Error(`Raid log ${reportId} vanished before it could be linked`);
      }
      return { kind: "created" as const, raid: inserted };
    });

    if (claim.kind === "existing") {
      return await respondWithExistingRaid(claim.raidId);
    }

    // What raid.insertRaid does once the raid and its log are linked. Signup linking is
    // best-effort and never fails raid creation (see its own comment).
    await runPostRaidCreationSignupLinking(claim.raid.raidId);
    await publishAchievementEvaluate(claim.raid.raidId, "signup_link_resolved");
    invalidateAttendanceByZoneCache({ attendee: true, bench: true });
    const newRaid = claim.raid;

    // Get participant count from raidLog
    const participantCount = Object.keys(raidLog.participants || {}).length;
    const killCount = raidLog.kills?.length || 0;

    const baseUrl = getBaseUrl(request);
    const raidUrl = `${baseUrl}${raidPath(newRaid.raidId, newRaid.name)}`;

    const payload: CreateRaidResult = {
      success: true,
      isNew: true,
      raidId: newRaid.raidId,
      raidName: newRaid.name,
      zone: raidLog.zone ?? "Unknown",
      date: getEasternDate(raidLog.startTimeUTC),
      participantCount,
      killCount,
      raidUrl,
    };
    return await compressResponse(payload, request);
  } catch (error) {
    logger.error({ err: error }, "Error creating raid");
    const response = await compressResponse(
      { success: false, error: "Internal server error" },
      request,
    );
    return new NextResponse(response.body, {
      status: 500,
      headers: response.headers,
    });
  }
}
