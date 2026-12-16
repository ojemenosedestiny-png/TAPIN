import { describe, expect, it } from "vitest";
import { BREAK_DEFAULTS, awayNote, backAfter, breakLimit, breakOptions, timeAway } from "@/lib/staff-breaks";
import { accessFor, allows, featureForKind } from "@/lib/plans";
import { parsePhrase, phraseText } from "@/lib/voice-phrases";

describe("stepping out", () => {
  it("offers four reasons with the limits from Settings", () => {
    expect(breakOptions(BREAK_DEFAULTS).map((b) => [b.label, b.minutes])).toEqual([["Lunch", 60], ["Meeting", 120], ["Errand", 45], ["Other", 30]]);
    expect(breakLimit({ ...BREAK_DEFAULTS, lunch_minutes: 40 }, "lunch")).toBe(40);
  });
  it("counts the time away and how much was over the limit", () => {
    const out = new Date("2027-01-04T12:00:00Z");
    expect(timeAway(out, new Date("2027-01-04T12:48:30Z"), 60)).toEqual({ minutes: 48, over: 0 });
    expect(timeAway(out, new Date("2027-01-04T13:00:40Z"), 60)).toEqual({ minutes: 60, over: 0 });
    expect(timeAway(out, new Date("2027-01-04T13:20:00Z"), 60)).toEqual({ minutes: 80, over: 20 });
    expect(backAfter(0)).toBe("Less than a minute");
    expect(backAfter(80)).toBe("1h 20m");
    expect(awayNote("lunch", "1:02 PM")).toBe("Lunch since 1:02 PM");
  });
  it("is for offices only", () => {
    expect(["organisation", "school", "church"].map((k) => featureForKind("staff_breaks", k))).toEqual([true, false, false]);
    expect(allows(accessFor("basic"), "staff_breaks")).toBe(false);
  });
  it("has its own words for the kiosk voice", () => {
    expect(phraseText(parsePhrase({ kind: "welcome_back", name: "Ada" })!)).toBe("Welcome back, Ada.");
    expect(phraseText(parsePhrase({ kind: "step_choose", name: "Ada" })!)).toBe("Ada, going home, or stepping out?");
  });
});
