import { describe, expect, it } from "vitest";
import {
  addDays, clampSlide, inSlotWindow, isCoverage, isShort, isoDay, minutesOf, mondayOf, nextSlot, periodMinutes, slotForTap, slotsInRoom, zonedInstant,
  type Slot,
} from "@/lib/lesson-loop";

const slot = (o: Partial<Slot>): Slot => ({
  slot_id: "s", class_id: "jss1", subject_id: "maths", staff_id: "t1", classroom_id: null, period_id: "p",
  period_name: "Period 1", starts_at: "08:00:00", ends_at: "08:40:00", week_start: "2027-01-11", ...o,
});

describe("weeks and days", () => {
  it("knows Monday to Sunday", () => {
    expect(isoDay("2027-01-11")).toBe(1); // a Monday
    expect(isoDay("2027-01-17")).toBe(7);
    expect(mondayOf("2027-01-14")).toBe("2027-01-11");
    expect(mondayOf("2027-01-17")).toBe("2027-01-11");
    expect(mondayOf("2027-01-11")).toBe("2027-01-11");
    expect(addDays("2027-01-11", -7)).toBe("2027-01-04");
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
  });
  it("reads times and period lengths", () => {
    expect(minutesOf("08:40:00")).toBe(520);
    expect(minutesOf("08:40")).toBe(520);
    expect(periodMinutes("08:00:00", "08:40:00")).toBe(40);
  });
  it("turns a school's local time into the real instant", () => {
    expect(zonedInstant("2027-01-11", "08:40:00", "Africa/Lagos").toISOString()).toBe("2027-01-11T07:40:00.000Z");
    expect(zonedInstant("2027-01-11", "00:30", "Africa/Lagos").toISOString()).toBe("2027-01-10T23:30:00.000Z");
    expect(zonedInstant("2027-07-01", "09:00", "Europe/London").toISOString()).toBe("2027-07-01T08:00:00.000Z");
  });
});

describe("which lesson a tap is for", () => {
  it("opens 10 minutes before the period and closes at its end", () => {
    const s = slot({});
    expect(inSlotWindow(s, "07:49")).toBe(false);
    expect(inSlotWindow(s, "07:50")).toBe(true);
    expect(inSlotWindow(s, "08:39")).toBe(true);
    expect(inSlotWindow(s, "08:40")).toBe(false);
  });
  it("takes the teacher's own slot for this class's reader only", () => {
    const slots = [slot({ slot_id: "a" }), slot({ slot_id: "b", class_id: "jss2" }), slot({ slot_id: "c", staff_id: "t2" })];
    expect(slotForTap(slots, { staffId: "t1", localTime: "08:05", classId: "jss1", classroomId: null, homeClassId: null })?.slot_id).toBe("a");
    expect(slotForTap(slots, { staffId: "t1", localTime: "08:05", classId: "jss3", classroomId: null, homeClassId: null })).toBeNull();
    expect(slotForTap(slots, { staffId: "t3", localTime: "08:05", classId: "jss1", classroomId: null, homeClassId: null })).toBeNull();
  });
  it("never starts a free period", () => {
    expect(slotForTap([slot({ subject_id: null, staff_id: "t1" })], { staffId: "t1", localTime: "08:05", classId: "jss1", classroomId: null, homeClassId: null })).toBeNull();
  });
  it("a reader in a room takes that room's slots, or its home class's with no room set", () => {
    const slots = [slot({ slot_id: "lab", class_id: "jss2", classroom_id: "lab" }), slot({ slot_id: "home", starts_at: "09:00:00", ends_at: "09:40:00" })];
    expect(slotForTap(slots, { staffId: "t1", localTime: "08:05", classId: null, classroomId: "lab", homeClassId: null })?.slot_id).toBe("lab");
    expect(slotForTap(slots, { staffId: "t1", localTime: "09:05", classId: null, classroomId: "room1", homeClassId: "jss1" })?.slot_id).toBe("home");
    expect(slotForTap(slots, { staffId: "t1", localTime: "09:05", classId: null, classroomId: "lab", homeClassId: null })).toBeNull();
  });
  it("a shared-room reader with no room takes any of the teacher's slots, the earliest first", () => {
    const slots = [slot({ slot_id: "late", starts_at: "08:05:00", ends_at: "08:45:00" }), slot({ slot_id: "early" })];
    expect(slotForTap(slots, { staffId: "t1", localTime: "08:06", classId: null, classroomId: null, homeClassId: null })?.slot_id).toBe("early");
  });
});

describe("the board's day", () => {
  it("lists a room's lessons in order and finds the next", () => {
    const slots = [
      slot({ slot_id: "2", starts_at: "09:00:00", ends_at: "09:40:00" }),
      slot({ slot_id: "1" }),
      slot({ slot_id: "free", subject_id: null, staff_id: null, starts_at: "10:00:00", ends_at: "10:40:00" }),
      slot({ slot_id: "other", class_id: "jss2" }),
    ];
    const here = slotsInRoom(slots, "room1", "jss1");
    expect(here.map((s) => s.slot_id)).toEqual(["1", "2"]);
    expect(nextSlot(here, "08:10")?.slot_id).toBe("2");
    expect(nextSlot(here, "09:30")).toBeNull();
  });
  it("keeps the slide inside the lesson", () => {
    expect(clampSlide(5, 3)).toBe(2);
    expect(clampSlide(-1, 3)).toBe(0);
    expect(clampSlide(2, 0)).toBe(0);
  });
});

describe("short lessons and coverage", () => {
  it("is short under 60% of the period", () => {
    expect(isShort(23, 40)).toBe(true);
    expect(isShort(24, 40)).toBe(false);
    expect(isShort(10, null)).toBe(false);
    expect(isShort(10, 0)).toBe(false);
  });
  it("knows the three answers", () => {
    expect(isCoverage("full")).toBe(true);
    expect(isCoverage("partial")).toBe(true);
    expect(isCoverage("none")).toBe(true);
    expect(isCoverage("some")).toBe(false);
  });
});
