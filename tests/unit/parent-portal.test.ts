import { describe, expect, it } from "vitest";
import {
  announcementSchema, announcementsForKids, groupAttendance, isChildTab, newThreadSchema, receiptNo, replySchema, unreadForParent, unreadForStaff,
  type Announcement,
} from "@/lib/parent-portal";
import { areaForPath, canAccess, canAccessAs } from "@/lib/auth/roles";
import { navFor } from "@/components/dashboard/nav";
import { buildDay, type DayInput } from "@/lib/timeline";

const U = "00000000-0000-4000-8000-000000000001";

describe("announcements", () => {
  it("needs a title, a message, and a class when it's for one class", () => {
    expect(announcementSchema.safeParse({ title: "Break", body: "Closes Friday", audience: "school", classId: null }).success).toBe(true);
    expect(announcementSchema.safeParse({ title: "Trip", body: "Zoo", audience: "class", classId: null }).success).toBe(false);
    expect(announcementSchema.safeParse({ title: "Break", body: "x".repeat(2001), audience: "school", classId: null }).success).toBe(false);
    expect(announcementSchema.safeParse({ title: " ", body: "Closes", audience: "school", classId: null }).success).toBe(false);
  });
  it("a parent sees school-wide ones of their children's schools and their children's classes only, newest first", () => {
    const a = (o: Partial<Announcement>): Announcement => ({ id: Math.random().toString(), school_id: "A", audience: "school", class_id: null, title: "t", body: "b", posted_at: "2027-01-10T08:00:00Z", ...o });
    const list = [
      a({ id: "school-A", posted_at: "2027-01-09T08:00:00Z" }), a({ id: "class-1", audience: "class", class_id: "c1", posted_at: "2027-01-11T08:00:00Z" }),
      a({ id: "class-2", audience: "class", class_id: "c2" }), a({ id: "school-B", school_id: "B" }),
    ];
    expect(announcementsForKids(list, [{ school_id: "A", class_id: "c1" }]).map((x) => x.id)).toEqual(["class-1", "school-A"]);
    expect(announcementsForKids(list, [])).toEqual([]);
  });
});

describe("messages", () => {
  it("checks a new message and a reply", () => {
    expect(newThreadSchema.safeParse({ studentId: U, recipient: "office", subject: "Fees", body: "Hello" }).success).toBe(true);
    expect(newThreadSchema.safeParse({ studentId: U, recipient: "principal", subject: "Fees", body: "Hello" }).success).toBe(false);
    expect(newThreadSchema.safeParse({ studentId: "x", recipient: "office", subject: "Fees", body: "Hello" }).success).toBe(false);
    expect(replySchema.safeParse({ threadId: U, body: "  " }).success).toBe(false);
    expect(replySchema.safeParse({ threadId: U, body: " ok " }).data?.body).toBe("ok");
  });
  it("unread: the other side wrote last and this side hasn't opened it since", () => {
    const t = { last_sender: "staff" as const, last_message_at: "2027-01-10T10:00:00Z", parent_read_at: "2027-01-10T09:00:00Z", staff_read_at: "2027-01-10T10:00:00Z" };
    expect(unreadForParent(t)).toBe(true);
    expect(unreadForStaff(t)).toBe(false);
    expect(unreadForParent({ ...t, parent_read_at: "2027-01-10T10:05:00Z" })).toBe(false);
    expect(unreadForStaff({ ...t, last_sender: "parent", staff_read_at: null })).toBe(true);
  });
});

describe("the child's pages", () => {
  it("groups school days by term, else by month, newest first, without pending days", () => {
    const days = [
      { date: "2027-01-05", status: "present" as const }, { date: "2027-01-06", status: "late" as const }, { date: "2026-12-10", status: "absent" as const },
      { date: "2026-12-11", status: "excused" as const }, { date: "2027-01-07", status: "pending" as const },
    ];
    const byTerm = groupAttendance(days, [{ name: "Second term", starts_on: "2027-01-04", ends_on: "2027-04-02" }]);
    expect(byTerm[0]).toMatchObject({ label: "Second term", schoolDays: 2, present: 1, late: 1 });
    expect(byTerm[1]).toMatchObject({ label: "December 2026", schoolDays: 2, absent: 1, excused: 1 });
  });
  it("a short receipt number, the same everywhere", () => {
    expect(receiptNo("TAPIN-FEE-0A1B2C3D4E5F")).toBe("1B2C3D4E5F");
    expect(receiptNo("cash-2027-01-10-abc123")).toBe("0110ABC123");
  });
  it("only known tabs", () => {
    expect(isChildTab("fees")).toBe(true);
    expect(isChildTab("results")).toBe(false);
  });
  it("the timeline shows a finished quiz", () => {
    const d: DayInput = {
      date: "2027-01-10", tz: "Africa/Lagos", now: new Date("2027-01-10T15:00:00Z"), transport: "parent", excusedReason: null, lunchEnd: null,
      attendance: { sign_in_at: "2027-01-10T06:50:00Z", sign_out_at: "2027-01-10T13:30:00Z", picked_up_by: "Mrs Okoro", late: false },
      lessons: [], taps: [], outings: [], notes: new Map(), sickBay: [], purchases: [],
      quizzes: [{ at: "2027-01-10T10:00:00Z", subject: "Maths", topic: "Fractions", score: 4, total: 5 }],
    };
    const items = buildDay(d);
    expect(items.map((i) => i.kind)).toEqual(["arrived", "quiz", "left"]);
    expect(items[1]!.title).toBe("Quiz: Maths · Fractions, 4/5");
    expect(items[2]!.title).toContain("Picked up by Mrs Okoro");
  });
});

describe("who opens what", () => {
  it("admins have Messages and Announcements; a teacher has Messages only; others neither", () => {
    expect(canAccess("school_admin", "announcements") && canAccess("director", "announcements")).toBe(true);
    expect(canAccess("teacher", "messages")).toBe(true);
    expect(canAccess("teacher", "announcements")).toBe(false);
    expect(canAccess("accountant", "messages") || canAccess("nurse", "messages")).toBe(false);
    expect(areaForPath("/messages/abc")).toBe("messages");
    expect(canAccessAs("school_admin", "messages", "organisation")).toBe(false);
  });
  it("the menu items need the parent portal module", () => {
    const items = navFor("school_admin").filter((i) => i.href === "/messages" || i.href === "/announcements");
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.feature === "parent_portal")).toBe(true);
  });
});
