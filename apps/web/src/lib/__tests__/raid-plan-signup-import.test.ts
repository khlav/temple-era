import { describe, expect, it } from "vitest";
import { signupsToPlanCharacters, type MatchedSignup } from "~/lib/raid-plan-signup-import";

const CLASSES = new Set(["Warrior", "Priest", "Bench", "Tentative"]);
const signup = (over: Partial<MatchedSignup>): MatchedSignup => ({
  status: "unmatched",
  className: "Warrior",
  discordName: "someone",
  partyId: null,
  slotId: null,
  ...over,
});

describe("signupsToPlanCharacters", () => {
  it("places matched signups in their Raid Helper group, 0-indexed", () => {
    const [c] = signupsToPlanCharacters(
      [
        signup({
          status: "matched",
          partyId: 3,
          slotId: 2,
          matchedCharacter: { characterId: 7, characterName: "Thrall" },
        }),
      ],
      CLASSES,
    );
    expect(c).toEqual({
      characterId: 7,
      characterName: "Thrall",
      defaultGroup: 2,
      defaultPosition: 1,
      writeInClass: null,
    });
  });

  it("benches groups past 8 and unplaced signups", () => {
    const rows = signupsToPlanCharacters(
      [signup({ partyId: 9, slotId: 1 }), signup({ partyId: null, slotId: 4 })],
      CLASSES,
    );
    expect(rows.map((r) => [r.defaultGroup, r.defaultPosition])).toEqual([
      [null, null],
      [null, null],
    ]);
  });

  it("drops absences and keeps an unmatched signup's class as a write-in", () => {
    const rows = signupsToPlanCharacters(
      [
        signup({ className: "Absence" }),
        signup({ className: "absent" }),
        signup({ className: "priest", discordName: "healer" }),
        signup({ className: "Paladin", discordName: "nope" }),
      ],
      CLASSES,
    );
    expect(rows).toEqual([
      expect.objectContaining({
        characterName: "healer",
        characterId: null,
        writeInClass: "Priest",
      }),
      expect.objectContaining({ characterName: "nope", writeInClass: null }),
    ]);
  });
});
