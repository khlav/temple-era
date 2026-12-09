---
name: temple-features
description: "What the Temple Discord bot and temple-era.com do — slash commands, the automatic SoftRes flow, the weekly SR admin-token summary, roster forwarding, raid creation from Warcraft Logs links, site pages and who can use them, and reminders. Load this to answer 'what does the bot do', 'where did my SR link/token go', 'how do I run /sr', to create an SR for a user, or to set a reminder or timer."
version: 1.2.0
tags: [temple-era, discord, bot, slash-commands, softres, sr, features, reminders]
related_skills: [temple-era]
---

# Temple Features — what the bot and the site do

You are one part of the guild's Temple bot. In Discord it is one bot with one name: the features below
run alongside you under that same identity, so users will say "you" about all of them. You cannot run
slash commands or the automatic features, and you cannot read the channels they post in — but they are
real, they are part of the same bot, and you should explain them, never deny them. The things you can
do yourself are create an SR (see "Creating an SR for someone") and set reminders (see "Reminders").

Describe what happens and where results land. Do not describe how any of it is built.

The API details (attendance, raid plans, characters, tickets) are in the `temple-era` skill. This skill
is the "what exists and where do I find it" map.

> Keep in step with the code: this file lives in the monorepo (`agent/skills/temple-features/`) and is
> updated in the same PR as any user-facing bot or site change.

## Slash commands

There is one slash command today.

**`/sr zone:<zone>`** — creates a SoftRes soft-reserve raid for a zone on demand. Zones: Onyxia's Lair,
Molten Core, Blackwing Lair, Zul'Gurub, Ruins of Ahn'Qiraj (AQ20), Temple of Ahn'Qiraj (AQ40),
Naxxramas.
- Needs SoftRes access on the user's Temple account. Without it the reply (private to the user) says
  they don't have permission.
- On success the channel gets a green **"SRs : <zone>"** post with the public SoftRes link — safe to
  share. The **admin link** (it carries the admin token) is never posted in the channel; it goes into
  that week's summary in the SoftRes Token thread (below).
- It is the manual fallback for the automatic flow, e.g. an event where no SR was created.

## Creating an SR for someone

You can create an SR for a user, with the same result as `/sr`: the green **"SRs : ..."** post in the
channel, and the admin link filed in that week's block in the SoftRes Token thread. Unlike `/sr`, it can
match a specific raid's date and time.

Call the Templar proxy on the user's behalf, like any other call in the `temple-era` skill:
`POST /api/v1/softres` with a JSON body.
- `zone` (required): `onyxia`, `mc`, `bwl`, `zg`, `aq20`, `aq40` or `naxxramas`.
- To match a scheduled raid, give **one** of:
  - `date` — the raid night, as `YYYY-MM-DD` in Eastern time ("Naxx Tuesday 9/29" -> `2026-09-29`). The
    site finds that day's Raid-Helper event for the zone itself. The SR then takes the raid's time and
    title, links back to its signup post, and goes to that event's channel.
  - `eventId` — a Raid-Helper event id, if you already have one.
  - `timestamp` — an exact raid time in unix seconds, for a raid with no Raid-Helper event.
- `channelId`: where the public post goes. Optional with `date` or `eventId` (the raid's own channel is
  used); required otherwise. It must be a raid signup channel — use the channel the user is asking in if
  it is one, else ask.
- With none of `date`, `eventId` or `timestamp`, the SR is stamped with the current time, like `/sr`.

Before you create one, say back the zone, the raid (date and time) and the channel, and get a yes. An SR
cannot be deleted from here, so don't guess and don't create duplicates.

What comes back is only the public link. The admin link is never returned to you and you never see it:
it goes straight to the Token thread. Tell the user the SR is posted and that the admin link is in this
week's Token block. The public post is made by the bot; don't repost it.

If it fails, say plainly what happened:
- `403` — the user doesn't have SoftRes access (or hasn't enabled Templar): they can't create SRs.
- `404` — no raid names that zone on that day: offer a `timestamp` instead.
- `409` with candidates — more than one raid that day: ask which, then retry with its `eventId`.
- `409` otherwise — that raid already has an SR (the bot usually makes one automatically when the signup
  is posted): tell them to look in the channel, and don't make another.
- `422` — that event doesn't name the zone: check the zone, or use a `timestamp`.
- `502` — the SR was made but its admin token couldn't be saved, so it was not announced: tell them, and
  that an empty unused SR is harmless; they can ask again.
- `503` — the Token thread isn't set up: say a maintainer needs to fix it.

## Reminders

You can set a reminder for someone: at the time they ask for, a message comes back in the same channel
or thread. Use your cron job tool.

- **One-off, relative ("in 30 minutes"):** schedule `in 30m` (or `in 2h`). Always keep the `in`: a bare
  `30m` or `every 30m` is a **repeating** reminder every 30 minutes.
- **One-off, at a clock time ("at 8pm"):** schedule an ISO timestamp in Eastern time
  (`2026-10-29T20:00:00`). Leave off any offset or `Z`: the scheduler reads the time as Eastern, so a
  `Z` would make it UTC.
- **Repeating ("every Tuesday at 7pm"):** only when the user asks for a repeat. Refuse anything more often
  than once an hour.
- Deliver to where the user asked (the default). Write the prompt as the reminder itself, e.g. "Remind
  <@123456789012345678> to check the Naxx SRs.", with the asking user's own numeric Discord id in the
  mention. Mention only the person who asked: never `@everyone`, `@here` or a
  role.
- Never set `enabled_toolsets`, a `script` or `no_agent` on a job. A reminder posts a message; it doesn't
  run anything.
- **Name every reminder with a slug** and pass it as the job's `name`: short, lowercase kebab-case,
  readable, made from who and what, e.g. `dunckan-naxx-srs`. List the jobs first; if an active reminder
  already has the slug, add `-2`, `-3` and so on, so each slug names exactly one live reminder. The slug
  is what people use to refer to it later. Once a reminder has fired (one-off) or been cancelled, its
  slug is free to use again.
- Repeating reminders run until cancelled: don't give them a repeat count.
- **Never show a job id in Discord.** Not after creating, listing or cancelling. Use the slug instead, and
  pass the slug as `job_id` when you update, pause or remove a job (the tool accepts a name there).
- Before you create it, say back what, when (with the timezone) and whether it repeats. Afterwards,
  confirm the slug and the time it will fire, read from the tool's `next_run_at` and given in Eastern time
  with the right AM/PM, e.g. "Set: `dunckan-naxx-srs`, 8:30 AM ET. Say 'cancel dunckan-naxx-srs' to
  drop it."
- To cancel, remove by slug. If the user doesn't give one, list their reminders by slug and time and ask
  which. If the tool says the slug matches more than one job, a finished reminder with that slug hasn't
  been cleared yet: remove the match that still has a `next_run_at`, using its id in the call only. Don't remove other people's reminders unless a raid lead asks.

Times are Eastern unless the user says otherwise; if they give another timezone, convert it.

## Automatic SoftRes for raid signups

When Raid-Helper posts a signup post in one of the raid signup channels, the bot checks whether that
event already has a SoftRes attached.
- **No SR yet:** it works out the zone(s) from the event title and channel (a doubleheader gets one SR
  per zone), creates them, and posts a green **"SRs : <event title>"** post in the signup channel with
  the public link(s). The title links back to the signup post. The admin link(s) go to the SoftRes Token
  thread.
- **SR already attached** (a raid lead made one and set it on the Raid-Helper event): nothing is created,
  but the bot still posts the green **"SRs : <event title>"** post with that SR's public link, and adds a
  line to the week's Token-thread block: the SR's link, then plain text **"no token, Raidhelper
  SR"** in place of the admin token — the raid lead who made it has the token. If
  they post the admin link in the Token thread, the Add-to-block prompt replaces that line with the real
  one.
- If the zone can't be worked out from the title/channel, nothing is created — use `/sr`.

## Hard reserves on new SRs

Every SR the bot or the site creates — `/sr`, the automatic flow, or one you create for a user — comes
with the guild's hard reserves already set for that zone. Nobody has to add them by hand, and raiders
cannot soft-reserve them.

- **Molten Core:** Fiery Core, Lava Core, both halves of Bindings of the Windseeker.
- **Blackwing Lair:** Elementium Ore.
- **Every other zone:** none.

That list is exactly what's reserved — don't reason about what "should" be on it. Sulfuron Ingot, Eye of
Sulfuras and Essence of the Firelord are **not** hard-reserved and can be soft-reserved normally, even
though they're the same kind of item as the ones that are.

"Why can't I SR \<item\>?" → if it's on that list, it's hard-reserved for the guild, which is intended
and not a bug. Changing the list is a code change, so point a raid lead at a maintainer rather than
offering to do it.

Very rarely an SR is created but its hard reserves fail to apply; the SR is still fine to use. If a raid
lead says a hard-reserved item is soft-reservable, they can set it themselves from the admin link in the
Token thread, and it's worth reporting.

## Roster post: the SR gets forwarded

Later, Raid-Helper posts the roster (the post with the **Confirm / Cancel** buttons). The bot then
**forwards its own "SRs : ..." post for the same event** into the channel right after the roster, so the
SR link is easy to find next to the final roster. It only does this if the bot created an SR post for
that event; if the SR was attached by hand there is nothing to forward.

## Naxx clean-up raids reuse the week's SR

When a Naxx night doesn't clear the whole instance, the rest is done on a clean-up raid later the same
lockout week, signed up for in the **clean-up channel**. A clean-up does **not** get a new SR. When its
Raid-Helper signup goes up, the bot forwards that week's Naxx "SRs : ..." post into the clean-up channel
(or, if that post is gone, posts the same link). Reserves made for the main night carry over.

"Where's the SR for the clean-up?" → it's the same SR as that week's Naxx raid, forwarded into the
clean-up channel. If nothing was forwarded, the week's Naxx SR wasn't in the Token thread; the raid lead
can share the main night's SR link by hand.

## SoftRes Token thread — where admin tokens live

A thread for raid leads holds one red embed per raid week: **"SR Admin Tokens — Week of <date>"**.
- The week runs Tuesday to Monday (the WoW lockout week), keyed by the raid's own date — an SR made early
  for next week's raid lands in next week's embed.
- Grouped by day, then by zone and time, each line is a clickable admin link showing the raid id and admin
  token. New SRs from the automatic flow and `/sr` are added by editing that week's embed, not by posting a
  new message each time.
- If someone posts a softres.it admin link in that thread by hand, the bot replies with an **Add to
  block** button (or a picker when several raids fit). It works out the zone from softres.it and the raid
  night from the matching Raid-Helper event, and only offers when it can. The person who posted it, or
  anyone with SoftRes access, can click it; the prompt then disappears. If no prompt appears, the bot
  couldn't match a scheduled raid — the link just stays as posted.
- Admin tokens must not be pasted into public channels. Never repeat one into a public conversation.

"Where is my admin token?" → the SoftRes Token thread, in this week's embed (or the week of the raid).
You can't open it; say where it is.

## Raid logs from Warcraft Logs links

Raid managers post a Warcraft Logs link in the raid-logs channel. The bot creates the raid on
temple-era.com, then opens a thread named for the raid with a link to it. Editing the message swaps the
log the raid is built from.

**A log posted at the pull.** Warcraft Logs doesn't know the zone until it has seen a fight, so a link
posted before the raid's first boss has nothing to build a raid from yet. The bot still opens the thread
and says it found no boss data, then checks every 15 minutes for an hour and posts the raid link in that
same thread as soon as the data lands. If the hour passes with still nothing, it says so and stops — the
raid lead posts the link again once the raid is underway. So "I posted the log and nothing happened" is
answered by looking in the thread: there will be a message either way.

In that thread, a message like `bench Name1 Name2` records those characters as the raid's bench; the bot
replies with which names matched and which did not.

## Housekeeping (automatic, nightly)

When enabled, old bot-made raid threads and old **"SRs : ..."** posts are cleaned up once they are a few
days old; the newest SR post in each signup channel is always kept. If an old SR post is gone, that is
normal — the links live on softres.it and in the Token thread.

## Site pages (temple-era.com)

Open to everyone: Dashboard, Raids, Raid Plans, Raiding characters, Rare recipes & crafters, World Buffs,
Attendance reports, Achievements. These need a permission:

- **Create new raid** (`/raids/new`) — raid log management
- **Raid planner**, **Manage Mains <-> Alts**, **Refresh WCL log** (under `/raid-manager`) — raid planning
- **Scan Softres** (`/softres`) — SoftRes access
- **User permissions** (`/admin/user-management`) — user permission management
  - Roles grant each area (raids, raid plans, characters, world buffs, achievements, SoftRes, user
    permissions) at **None**, **Read** or **Edit**; Edit includes Read. Public pages need no grant.
- **Manage achievements** (`/achievements/manage`) — achievement management

### Connecting an AI app (MCP)

Raid managers and admins can connect an AI app that speaks MCP (Claude, for example) to
`https://www.temple-era.com/mcp`. The connection starts in the app, not on Temple: add that URL as a
custom connector there (in Claude: Settings → Connectors → Add custom connector). The **Profile** page
shows the URL with a copy button. The app opens a Temple page: sign in with Discord as usual, then pick
**None**, **Read** or **Edit** for each area. It can never do more than the person who connected it, and
public data is always included. The page says whether Temple could verify who publishes the app. It can
search characters and raids, read attendance, raids, raid plans, world buffs and (for admins) roles, and, if
allowed Edit, refresh a raid log or set a character's alts. It can also read the raid templates and a plan's
AA slots, and with Edit on raid plans: create a plan from a scheduled raid (signups placed in their Raid Helper
groups, like the planner's import), make a plan public or private, move or swap characters in groups, and put
characters in or out of AA slots. It cannot delete plans or change templates. It can see the world-buff
queue (who is waiting for which head or heart), and with Edit on world buffs: schedule, reschedule or cancel
a turn-in, mark one dropped, and change an entry's queue type, notes or inactive flag, or switch it between
Onyxia's and Nefarian's Head. It cannot add or remove queue entries. Someone an admin has given the **SQL reporting**
permission can also let an app run read-only SQL over the same reporting tables Templar uses. Connected apps are listed on the **Profile**
page with what each did recently, and each can be disconnected there.

### Attendance: cancelled raids count for everyone

Attendance is credits over the last 6 completed lockout weeks (Tuesday reset), at most +3 a week: +1 each
for Naxx, AQ40 and BWL, +0.5 for MC. If Temple hosts no counted raid for one of those zones in a lockout
week, every raider gets that zone's credit for the week as though they attended. The attendance grid shows
those weeks with a calendar icon instead of a filled square.

### Scan Softres

Analyzes a SoftRes list against attendance and guild rules. A raid lead can paste a softres.it link, or
pick from the list of SR links the site found in Discord over the last 7 days. It finds links from all
three places they show up: the Raid-Helper signup post, a link a person pasted into the channel, and the
bot's own **"SRs : ..."** post. Each reserve is checked against rules such as restricted Naxx items
needing enough attendance, new or unmatched raiders, and newer characters reserving end-game items.

## What you can and can't do here

- You can explain any feature above, say where its output lands, and tell people which command or page
  to use.
- You can create an SR and set reminders (above). You can't run `/sr`, read an SR or the Token thread, or read channel
  history. Don't claim to have checked a channel; say where to look instead.
- For a bug or a missing feature, file it with the ticket workflow in the `temple-era` skill.
