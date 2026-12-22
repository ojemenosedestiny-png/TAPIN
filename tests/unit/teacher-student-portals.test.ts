import { describe, expect, it } from "vitest";
import {
  assignmentMime, assignmentSchema, assignmentState, canSeeClass, canTeach, classReport, cleanFileName, handInSchema, isStudentTab, markSchema, markText,
  pathIsUnder, studentFilePrefix, subjectsIn, teacherFilePrefix, type TeachRights,
} from "@/lib/assignments";
import { parseUploaded } from "@/lib/assignments-server";
import { areaForPath, canAccess, canAccessAs } from "@/lib/auth/roles";
import { navFor } from "@/components/dashboard/nav";
import { FEATURES, FEATURE_PLAN, SCHOOL_FEATURES, featureForKind } from "@/lib/plans";

const C = "00000000-0000-4000-8000-000000000001", S = "00000000-0000-4000-8000-000000000002", S2 = "00000000-0000-4000-8000-000000000003";
const form = (o: Record<string, string> = {}) => ({ class_id: C, subject_id: S, title: "Fractions", instructions: "", due_date: "2027-02-01", due_time: "08:00", max_mark: "", ...o });

describe("setting an assignment", () => {
  it("needs a subject, a title and a due date and time; marks out of N are optional", () => {
    const ok = assignmentSchema.safeParse(form());
    expect(ok.success && ok.data.max_mark === null && ok.data.instructions === null).toBe(true);
    expect(assignmentSchema.safeParse(form({ max_mark: "20" })).data?.max_mark).toBe(20);
    expect(assignmentSchema.safeParse(form({ title: " " })).success).toBe(false);
    expect(assignmentSchema.safeParse(form({ subject_id: "" })).success).toBe(false);
    expect(assignmentSchema.safeParse(form({ due_date: "" })).success).toBe(false);
    expect(assignmentSchema.safeParse(form({ max_mark: "0" })).success).toBe(false);
    expect(assignmentSchema.safeParse(form({ max_mark: "2.5" })).success).toBe(false);
    expect(assignmentSchema.safeParse(form({ instructions: "x".repeat(4001) })).success).toBe(false);
  });
});

describe("marking", () => {
  it("a mark from 0 to the maximum, or a comment, or both", () => {
    const m = markSchema(20);
    expect(m.safeParse({ submission_id: C, mark: "15", feedback: "" }).data?.mark).toBe(15);
    expect(m.safeParse({ submission_id: C, mark: "17.5", feedback: "" }).success).toBe(true);
    expect(m.safeParse({ submission_id: C, mark: "21", feedback: "" }).success).toBe(false);
    expect(m.safeParse({ submission_id: C, mark: "-1", feedback: "" }).success).toBe(false);
    expect(m.safeParse({ submission_id: C, mark: "", feedback: "" }).success).toBe(false);
    expect(m.safeParse({ submission_id: C, mark: "", feedback: "Well done" }).data?.mark).toBeNull();
    expect(markSchema(null).safeParse({ submission_id: C, mark: "", feedback: "Good" }).success).toBe(true);
  });
  it("shows marks as 15/20, or just 15 without a maximum", () => {
    expect(markText(15, 20)).toBe("15/20");
    expect(markText(17.5, 20)).toBe("17.5/20");
    expect(markText(7, null)).toBe("7");
    expect(markText(null, 20)).toBeNull();
  });
});

describe("where a student is with an assignment", () => {
  const due = "2027-02-01T07:00:00Z", before = new Date("2027-01-31T10:00:00Z"), after = new Date("2027-02-02T10:00:00Z");
  it("to do, overdue, handed in, late or marked", () => {
    expect(assignmentState(due, null, before)).toBe("open");
    expect(assignmentState(due, null, after)).toBe("overdue");
    expect(assignmentState(due, { submitted_at: "2027-01-31T20:00:00Z", marked_at: null }, after)).toBe("handed_in");
    expect(assignmentState(due, { submitted_at: "2027-02-01T09:00:00Z", marked_at: null }, after)).toBe("late");
    expect(assignmentState(due, { submitted_at: "2027-02-01T09:00:00Z", marked_at: "2027-02-03T09:00:00Z" }, after)).toBe("marked");
  });
  it("a hand-in can be text only", () => {
    expect(handInSchema.safeParse({ body: "" }).data?.body).toBeNull();
    expect(handInSchema.safeParse({ body: "x".repeat(4001) }).success).toBe(false);
  });
});

describe("files", () => {
  it("takes documents and pictures only", () => {
    expect(assignmentMime("work.PDF")).toBe("application/pdf");
    expect(assignmentMime("photo.jpeg")).toBe("image/jpeg");
    expect(assignmentMime("essay.docx")).toContain("wordprocessingml");
    expect(assignmentMime("virus.exe")).toBeNull();
    expect(assignmentMime("page.html")).toBeNull();
  });
  it("keeps file names plain", () => {
    expect(cleanFileName("C:\\Users\\me\\My work (1).pdf")).toBe("My work (1).pdf");
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName("<script>.pdf")).toBe("script.pdf");
    expect(cleanFileName("")).toBe("File");
  });
  it("only accepts files inside the person's own folder", () => {
    const t = teacherFilePrefix("school", "user"), s = studentFilePrefix("school", "kid");
    expect(pathIsUnder(`${t}0b5f-aa.pdf`, t)).toBe(true);
    expect(pathIsUnder(`${s}0b5f-aa.pdf`, t)).toBe(false);
    expect(pathIsUnder(`${t}../other/x.pdf`, t)).toBe(false);
    expect(pathIsUnder(`${t}sub/x.pdf`, t)).toBe(false);
    expect(parseUploaded(JSON.stringify([{ path: `${s}abc-1.pdf`, name: "Work.pdf" }]), s)).toEqual([{ path: `${s}abc-1.pdf`, name: "Work.pdf" }]);
    expect(parseUploaded(JSON.stringify([{ path: `${t}abc-1.pdf`, name: "x" }]), s)).toBeNull();
    expect(parseUploaded(JSON.stringify(Array.from({ length: 6 }, (_, i) => ({ path: `${s}a${i}.pdf`, name: "x" }))), s)).toBeNull();
    expect(parseUploaded("not json", s)).toBeNull();
    expect(parseUploaded("", s)).toEqual([]);
  });
});

describe("who teaches what", () => {
  const classTeacher: TeachRights = { admin: false, ownClasses: new Set([C]), pairs: new Set() };
  const subject: TeachRights = { admin: false, ownClasses: new Set(), pairs: new Set([`${C}:${S}`]) };
  const admin: TeachRights = { admin: true, ownClasses: new Set(), pairs: new Set() };
  it("a class teacher has every subject of their class; a subject teacher only their own", () => {
    expect(canTeach(classTeacher, C, S2)).toBe(true);
    expect(canTeach(subject, C, S)).toBe(true);
    expect(canTeach(subject, C, S2)).toBe(false);
    expect(canTeach(subject, "other", S)).toBe(false);
    expect(canTeach(admin, "any", null)).toBe(true);
    expect(canSeeClass(subject, C) && !canSeeClass(subject, "other")).toBe(true);
    expect(subjectsIn(classTeacher, C)).toBeNull();
    expect([...(subjectsIn(subject, C) ?? [])]).toEqual([S]);
  });
});

describe("the class report", () => {
  it("attendance, quiz average, work handed in and marks per student, with a class average", () => {
    const r = classReport({
      students: [{ id: "a", name: "Ada" }, { id: "b", name: "Bola" }],
      schoolDays: 10, present: new Map([["a", 9], ["b", 5]]),
      quizzes: [{ student_id: "a", score: 4, total: 5 }, { student_id: "a", score: 3, total: 5 }, { student_id: "b", score: 1, total: 5 }],
      assignments: [{ id: "x", max_mark: 20 }, { id: "y", max_mark: null }],
      submissions: [{ assignment_id: "x", student_id: "a", mark: 15 }, { assignment_id: "y", student_id: "a", mark: null }, { assignment_id: "x", student_id: "b", mark: null }],
    });
    const [a, b] = r.rows;
    expect(a).toMatchObject({ attendance: 90, quizAverage: 70, quizzes: 2, handedIn: 2, set: 2, markAverage: 75 });
    expect(b).toMatchObject({ attendance: 50, quizAverage: 20, handedIn: 1, markAverage: null });
    expect(r.average).toMatchObject({ attendance: 70, quizAverage: 45, handedIn: 3, set: 4, markAverage: 75 });
  });
  it("no school days or quizzes shows as no value, not zero", () => {
    const r = classReport({ students: [{ id: "a", name: "Ada" }], schoolDays: 0, present: new Map(), quizzes: [], assignments: [], submissions: [] });
    expect(r.rows[0]).toMatchObject({ attendance: null, quizAverage: null, markAverage: null });
  });
});

describe("the portals in the app", () => {
  it("are school features in the Smart School package", () => {
    for (const f of ["teacher_portal", "student_portal"] as const) {
      expect(FEATURES).toContain(f);
      expect(FEATURE_PLAN[f]).toBe("standard");
      expect(SCHOOL_FEATURES).toContain(f);
      expect(featureForKind(f, "church") || featureForKind(f, "organisation")).toBe(false);
    }
  });
  it("teachers and admins have My teaching; others don't; churches and offices never", () => {
    expect(canAccess("teacher", "teach") && canAccess("school_admin", "teach") && canAccess("director", "teach")).toBe(true);
    expect(canAccess("nurse", "teach") || canAccess("accountant", "teach") || canAccess("cashier", "teach")).toBe(false);
    expect(canAccessAs("teacher", "teach", "church") || canAccessAs("school_admin", "teach", "organisation")).toBe(false);
    expect(areaForPath("/teach/class/abc")).toBe("teach");
    const item = navFor("teacher").find((i) => i.href === "/teach");
    expect(item?.feature).toBe("teacher_portal");
  });
  it("the student's tabs", () => {
    expect(isStudentTab("assignments") && isStudentTab("results")).toBe(true);
    expect(isStudentTab("fees")).toBe(false);
  });
});
