import { describe, expect, it } from "vitest";
import { canRemoveDoc, canUploadDoc, docMime, docPath, docPathOk, docTitle, isDocKind } from "@/lib/class-documents";
import { BACKUP_TABLES } from "@/lib/backup";
import { areaForPath, canAccess } from "@/lib/auth/roles";

const admin = { admin: true, ownClasses: new Set<string>(), pairs: new Set<string>() };
// Class teacher of A; teaches Maths (m) in B.
const teacher = { admin: false, ownClasses: new Set(["A"]), pairs: new Set(["B:m"]) };
const nobody = { admin: false, ownClasses: new Set<string>(), pairs: new Set<string>() };

describe("class documents: who may upload", () => {
  it("lets admins upload for any class or the whole school", () => {
    expect(canUploadDoc(admin, null, "calendar", null)).toBe(true);
    expect(canUploadDoc(admin, "Z", "scheme", "x")).toBe(true);
  });

  it("lets a teacher upload only for classes they teach", () => {
    expect(canUploadDoc(teacher, "A", "timetable", null)).toBe(true);
    expect(canUploadDoc(teacher, "B", "timetable", null)).toBe(true);
    expect(canUploadDoc(teacher, "C", "timetable", null)).toBe(false);
    expect(canUploadDoc(teacher, null, "calendar", null)).toBe(false);
    expect(canUploadDoc(nobody, "A", "other", null)).toBe(false);
  });

  it("lets a teacher add a subject's scheme only for a subject they teach (a class teacher: any subject)", () => {
    expect(canUploadDoc(teacher, "B", "scheme", "m")).toBe(true);
    expect(canUploadDoc(teacher, "B", "scheme", "eng")).toBe(false);
    expect(canUploadDoc(teacher, "A", "scheme", "eng")).toBe(true);
  });
});

describe("class documents: who may remove", () => {
  it("lets admins remove anything, and teachers only their own uploads for a class they teach", () => {
    expect(canRemoveDoc(admin, { class_id: null, created_by: "u2" }, "u1")).toBe(true);
    expect(canRemoveDoc(teacher, { class_id: "A", created_by: "t1" }, "t1")).toBe(true);
    expect(canRemoveDoc(teacher, { class_id: "A", created_by: "t2" }, "t1")).toBe(false);
    expect(canRemoveDoc(teacher, { class_id: "C", created_by: "t1" }, "t1")).toBe(false);
    expect(canRemoveDoc(teacher, { class_id: null, created_by: "t1" }, "t1")).toBe(false);
  });
});

describe("class documents: files", () => {
  it("accepts PDFs and pictures only", () => {
    expect(docMime("Timetable.PDF")).toBe("application/pdf");
    expect(docMime("scan.jpeg")).toBe("image/jpeg");
    expect(docMime("photo.png")).toBe("image/png");
    expect(docMime("x.webp")).toBe("image/webp");
    expect(docMime("notes.docx")).toBeNull();
    expect(docMime("clip.mp4")).toBeNull();
    expect(docMime("noext")).toBeNull();
  });

  it("keeps each file in its school's folder", () => {
    const p = docPath("s1", "c1", "id1", "pdf");
    expect(p).toBe("s1/c1/id1.pdf");
    expect(docPathOk(p, "s1", "c1")).toBe(true);
    expect(docPathOk(p, "s2", "c1")).toBe(false);
    expect(docPathOk(p, "s1", "c2")).toBe(false);
    expect(docPathOk("s1/school/x.pdf", "s1", null)).toBe(true);
    expect(docPathOk("s1/c1/../../s2/x.pdf", "s1", "c1")).toBe(false);
  });

  it("titles a document from its file name when none is given", () => {
    expect(docTitle("", "SSS3_first-term timetable.pdf")).toBe("SSS3 first term timetable");
    expect(docTitle("  First term   timetable ", "x.pdf")).toBe("First term timetable");
    expect(docTitle("", ".pdf")).toBe("Document");
    expect(docTitle("a".repeat(200), "x.pdf")).toHaveLength(120);
  });

  it("knows the kinds", () => {
    expect(isDocKind("scheme")).toBe(true);
    expect(isDocKind("homework")).toBe(false);
  });
});

describe("class documents: wiring", () => {
  it("is in the nightly backup", () => {
    expect(BACKUP_TABLES.map((t) => t.name)).toContain("class_documents");
  });

  it("is open to admins and teachers only", () => {
    expect(areaForPath("/documents")).toBe("documents");
    for (const r of ["director", "school_admin", "teacher"] as const) expect(canAccess(r, "documents")).toBe(true);
    for (const r of ["nurse", "accountant", "cashier", "transport", "super_admin"] as const) expect(canAccess(r, "documents")).toBe(false);
  });
});
