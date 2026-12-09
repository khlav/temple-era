/**
 * Turns Raid Helper signups, already matched to characters, into the roster a new raid plan is
 * created with. One implementation for the planner's import screen and MCP's create_raid_plan, so
 * both build the same plan from the same event.
 */

export type MatchedSignup = {
  status: string;
  className: string;
  discordName: string;
  partyId: number | null;
  slotId: number | null;
  matchedCharacter?: { characterId: number; characterName: string } | null;
};

export type PlanCharacterInput = {
  characterId: number | null;
  characterName: string;
  defaultGroup: number | null;
  defaultPosition: number | null;
  writeInClass: string | null;
};

export function signupsToPlanCharacters(
  matches: readonly MatchedSignup[],
  validWriteInClasses: ReadonlySet<string>,
): PlanCharacterInput[] {
  return (
    matches
      // Absences are signups saying they will not come.
      .filter((r) => !["absent", "absence"].includes(r.className.toLowerCase()))
      .map((r) => {
        // Raid Helper's party/slot are 1-indexed; groups past 8 are its bench.
        const defaultGroup = r.partyId !== null && r.partyId <= 8 ? r.partyId - 1 : null;
        const defaultPosition = defaultGroup !== null && r.slotId !== null ? r.slotId - 1 : null;
        const matched = r.status === "matched" && r.matchedCharacter ? r.matchedCharacter : null;
        // Unmatched signups keep their Raid Helper class (or status) as a write-in, if it is one.
        const normalizedClass = r.className
          ? r.className.charAt(0).toUpperCase() + r.className.slice(1).toLowerCase()
          : null;
        return {
          characterId: matched?.characterId ?? null,
          characterName: matched?.characterName ?? r.discordName,
          defaultGroup,
          defaultPosition,
          writeInClass:
            !matched && normalizedClass && validWriteInClasses.has(normalizedClass)
              ? normalizedClass
              : null,
        };
      })
  );
}
