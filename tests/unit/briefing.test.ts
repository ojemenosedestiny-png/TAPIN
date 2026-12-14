import { describe, expect, it } from "vitest";
import { DEFAULT_BRIEFING, briefingDue, briefingSections, briefingText, briefingVars, sinceLabel, type BriefingNumbers, type BriefingParts } from "@/lib/briefing";

const numbers = (o: Partial<BriefingNumbers> = {}): BriefingNumbers => ({
  today: "2027-01-18", since: "2027-01-15",
  attendance: { students: 420, in: 380, late: 23, excused: 12, staff: 40, staff_in: 37, staff_late: 2 },
  issues: { missing: 2, missing_open: 0, kinds: { unknown_card: 3, device_offline: 1 } },
  money: { fees_online: 45_000_000, fees_office: 12_000_000, fees_owing: 1_340_000_000, sales: 18_550_000, sales_count: 412, topups: 9_000_000 },
  waiting: { notes: 2, payouts: 1, calls: 3 },
  ...o,
});
const ALL: BriefingParts = { missing: true, fees: true, wallet: true, notes: true, chase: true };
const NONE: BriefingParts = { missing: false, fees: false, wallet: false, notes: false, chase: false };

describe("morning briefing", () => {
  it("sums up attendance so far, with staff", () => {
    expect(briefingSections(numbers(), ALL).attendance).toBe("380 of 420 children in, 23 late, 12 reported absent, 28 not in yet; staff 37 of 40 in, 2 late.");
    const quiet = numbers({ attendance: { students: 10, in: 10, late: 0, excused: 0, staff: 0, staff_in: 0, staff_late: 0 } });
    expect(briefingSections(quiet, ALL).attendance).toBe("10 of 10 children in.");
  });

  it("covers everything since the last school day (Friday, on a Monday)", () => {
    const { rest } = briefingSections(numbers(), ALL);
    expect(rest[0]).toBe("Since Friday: 2 missing-child alerts, all cleared, 3 unknown cards tapped, 1 reader went offline.");
    expect(rest[1]).toBe("Money since Friday: fees received ₦570,000 (₦450,000 online), ₦13,400,000 still owing; tuck shop ₦185,500 from 412 sales, top-ups ₦90,000.");
    expect(rest[2]).toBe("Waiting for you: 2 teacher notes to approve, 1 payout to approve, 3 absent children whose parents didn't reply.");
    expect(sinceLabel("2027-01-19", "2027-01-20")).toBe("yesterday");
  });

  it("leaves out what the school doesn't have", () => {
    const { rest } = briefingSections(numbers({ issues: { missing: 2, missing_open: 1, kinds: {} } }), NONE);
    expect(rest).toEqual(["Since Friday: no alerts."]);
    const withMissing = briefingSections(numbers({ issues: { missing: 2, missing_open: 1, kinds: {} } }), { ...NONE, missing: true });
    expect(withMissing.rest[0]).toBe("Since Friday: 2 missing-child alerts (1 never cleared).");
  });

  it("fits a WhatsApp template: four values, no line breaks", () => {
    const v = briefingVars("Bright Stars", numbers(), ALL);
    expect(v["1"]).toBe("Bright Stars");
    expect(v["2"]).toBe("Monday 18 January");
    for (const value of Object.values(v)) expect(value).not.toMatch(/\n/);
    expect(briefingText("Bright Stars", numbers(), ALL).split("\n")[0]).toBe("Good morning. Bright Stars, Monday 18 January:");
  });

  it("is due once, at or after the time, on school days, within 2 hours", () => {
    const base = { localDate: "2027-01-18", localTime: "08:30", weekday: 1, schoolDay: true, lastSentOn: null, settings: DEFAULT_BRIEFING };
    expect(briefingDue(base)).toBe(true);
    expect(briefingDue({ ...base, localTime: "08:29" })).toBe(false);
    expect(briefingDue({ ...base, localTime: "10:30" })).toBe(true);
    expect(briefingDue({ ...base, localTime: "10:31" })).toBe(false);
    expect(briefingDue({ ...base, lastSentOn: "2027-01-18" })).toBe(false);
    expect(briefingDue({ ...base, schoolDay: false })).toBe(false); // a holiday
    expect(briefingDue({ ...base, settings: { ...DEFAULT_BRIEFING, enabled: false } })).toBe(false);
    expect(briefingDue({ ...base, weekday: 6, schoolDay: false })).toBe(false);
    expect(briefingDue({ ...base, weekday: 6, schoolDay: false, settings: { ...DEFAULT_BRIEFING, weekends: true } })).toBe(true);
    expect(briefingDue({ ...base, localTime: "07:00", settings: { ...DEFAULT_BRIEFING, sendTime: "07:00" } })).toBe(true);
  });
});
