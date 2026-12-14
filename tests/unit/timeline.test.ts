import { describe, expect, it } from "vitest";
import { buildDay, daySummary, type DayInput } from "@/lib/timeline";

const D = "2027-01-18";
const at = (hm: string) => new Date(`${D}T${hm}:00+01:00`).toISOString();
const base = (over: Partial<DayInput> = {}): DayInput => ({
  date: D, tz: "Africa/Lagos", now: new Date(at("16:00")),
  attendance: { sign_in_at: at("07:42"), sign_out_at: at("15:10"), picked_up_by: "Mrs Obi", late: false },
  transport: "parent", excusedReason: null,
  lessons: [
    { id: "m", subject: "Maths", teacher: "Mr Okafor", startedAt: at("08:00"), endedAt: at("08:40"), readerUsed: true },
    { id: "e", subject: "English", teacher: "Mrs Ade", startedAt: at("09:00"), endedAt: at("09:40"), readerUsed: true },
    { id: "s", subject: "Science", teacher: "Mr Bello", startedAt: at("10:00"), endedAt: at("10:40"), readerUsed: true },
    { id: "late", subject: "French", teacher: "", startedAt: at("15:30"), endedAt: at("16:00"), readerUsed: true },
  ],
  taps: [
    { lessonId: "m", direction: "in", reason: null, source: "tap", at: at("08:02") },
    { lessonId: "e", direction: "in", reason: null, source: "tap", at: at("09:01") },
    { lessonId: "e", direction: "out", reason: "toilet", source: "tap", at: at("09:15") },
    { lessonId: "e", direction: "in", reason: null, source: "tap", at: at("09:21") },
  ],
  outings: [{ lessonId: "e", reason: "toilet", leftAt: at("09:15"), backAt: at("09:21") }],
  notes: new Map([["m", "Fractions: 1/2 + 1/4"]]),
  sickBay: [{ cameAt: at("11:10"), leftAt: at("11:40"), outcome: "back_to_class", note: "Headache, rested" }],
  purchases: [{ at: at("12:05"), totalKobo: 80000, items: [{ name: "Rice", qty: 1 }, { name: "Juice", qty: 1 }], vendor: "Tuck shop" }],
  lunchEnd: null,
  ...over,
});

describe("the day timeline", () => {
  it("puts the day in order with lessons, tap-outs, notes, food, sick bay and pickup", () => {
    const items = buildDay(base());
    expect(items.map((i) => i.title)).toEqual([
      "Arrived 7:42 AM",
      "Maths with Mr Okafor, 8:00 AM: in class",
      "English with Mrs Ade, 9:00 AM: in class",
      "Science with Mr Bello, 10:00 AM: missed",
      "Sick bay 11:10 AM–11:40 AM, back to class",
      "Bought Rice, Juice, ₦800, 12:05 PM",
      "Picked up by Mrs Obi 3:10 PM",
    ]);
    expect(items[1]!.lines).toEqual(["Teacher's note: Fractions: 1/2 + 1/4"]);
    expect(items[2]!.lines).toEqual(["Toilet 9:15 AM–9:21 AM"]);
    expect(items[3]!.tone).toBe("warn");
    expect(items[4]!.lines).toEqual(["Nurse's note: Headache, rested"]);
  });

  it("says when there was no purchase by the end of lunch (a fact, not an alarm)", () => {
    const items = buildDay(base({ purchases: [], lunchEnd: "12:45" }));
    const no = items.find((i) => i.kind === "no_lunch");
    expect(no).toMatchObject({ title: "No purchase at lunch", tone: "info" });
    expect(buildDay(base({ lunchEnd: "12:45" })).some((i) => i.kind === "no_lunch")).toBe(false);
    // Not before lunch has ended.
    expect(buildDay(base({ purchases: [], lunchEnd: "12:45", now: new Date(at("12:00")) })).some((i) => i.kind === "no_lunch")).toBe(false);
  });

  it("a teacher's absent mark is missed; a running lesson isn't missed yet", () => {
    const items = buildDay(base({
      attendance: { sign_in_at: at("07:42"), sign_out_at: null, picked_up_by: null, late: true },
      taps: [{ lessonId: "m", direction: "out", reason: "absent", source: "teacher", at: at("08:05") }],
      lessons: [
        { id: "m", subject: "Maths", teacher: "", startedAt: at("08:00"), endedAt: at("08:40"), readerUsed: true },
        { id: "e", subject: "English", teacher: "", startedAt: at("09:00"), endedAt: null, readerUsed: true },
      ],
      outings: [], notes: new Map(), sickBay: [], purchases: [], now: new Date(at("09:10")),
    }));
    expect(items.map((i) => i.title)).toEqual(["Arrived 7:42 AM (late)", "Maths, 8:00 AM: missed", "English, 9:00 AM: not tapped in yet"]);
  });

  it("a day off shows the reason; no day shows nothing", () => {
    expect(buildDay(base({ attendance: null, excusedReason: "Sick" })).map((i) => i.title)).toEqual(["Not in school: Sick"]);
    expect(buildDay(base({ attendance: null }))).toEqual([]);
  });

  it("TODAY on WhatsApp is one line", () => {
    const s = daySummary("Ada", buildDay(base({ attendance: { sign_in_at: at("07:42"), sign_out_at: null, picked_up_by: null, late: false }, sickBay: [], purchases: [] })));
    expect(s).toBe("Ada today: arrived 7:42 AM; Maths, 8:00 AM: in class; English, 9:00 AM: in class; Science, 10:00 AM: missed; French, 3:30 PM: missed; still in school.");
    expect(s).not.toContain("\n");
    expect(daySummary("Ada", [])).toBe("Ada hasn't tapped in at school today.");
  });
});
