import { describe, expect, it } from "vitest";
import { effectiveTermStart, patternPreview } from "@/lib/pattern-alerts";
import { patternSettingsSchema } from "@/lib/validation";

describe("effectiveTermStart", () => {
  it("guesses when the school hasn't set one", () => {
    expect(effectiveTermStart(null, "2026-12-12")).toBe("2026-09-01");
    expect(effectiveTermStart(null, "2027-02-10")).toBe("2027-01-01");
    expect(effectiveTermStart(null, "2027-05-02")).toBe("2027-04-15");
  });
  it("uses the school's date for this term, even a little before the guess", () => {
    expect(effectiveTermStart("2026-09-08", "2026-12-12")).toBe("2026-09-08");
    expect(effectiveTermStart("2026-08-28", "2026-12-12")).toBe("2026-08-28");
  });
  it("ignores a date in the future or left over from last term", () => {
    expect(effectiveTermStart("2026-12-20", "2026-12-12")).toBe("2026-09-01");
    expect(effectiveTermStart("2026-09-08", "2027-01-20")).toBe("2027-01-01");
  });
});

describe("patternPreview", () => {
  it("fills the fields and leaves unknown ones as typed", () => {
    expect(patternPreview("Hello from {school}. {first_name} {detail}. {oops}", "Greenfield"))
      .toBe("Hello from Greenfield. Chioma has been late the last 3 Mondays (most recently at 8:10 AM). {oops}");
  });
});

describe("patternSettingsSchema", () => {
  const base = {
    term_start: "2026-09-08", pattern_late_enabled: "on", pattern_late_count: "3", pattern_subject_count: "2",
    pattern_attendance_enabled: "on", pattern_attendance_percent: "90", pattern_spend_drop: "60",
    pattern_template: "Hello from {school}. We noticed that {first_name} {detail}.",
  };
  it("reads the form", () => {
    const r = patternSettingsSchema.parse(base);
    expect(r).toMatchObject({ term_start: "2026-09-08", pattern_late_enabled: true, pattern_subject_enabled: false, pattern_late_count: 3, pattern_spend_drop: 60 });
  });
  it("an empty term date means the guess", () => {
    expect(patternSettingsSchema.parse({ ...base, term_start: "" }).term_start).toBeNull();
  });
  it("refuses numbers out of range", () => {
    expect(patternSettingsSchema.safeParse({ ...base, pattern_late_count: "1" }).success).toBe(false);
    expect(patternSettingsSchema.safeParse({ ...base, pattern_attendance_percent: "100" }).success).toBe(false);
    expect(patternSettingsSchema.safeParse({ ...base, term_start: "soon" }).success).toBe(false);
  });
});
