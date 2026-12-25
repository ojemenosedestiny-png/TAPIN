/**
 * Class documents: a timetable, scheme of work, exam timetable, school calendar or other document uploaded as a PDF
 * or a picture, for one class or the whole school. Rules shared by the server and the upload form.
 */
import { canSeeClass, canTeach, type TeachRights } from "@/lib/assignments";

export const DOC_KINDS = ["timetable", "scheme", "exam_timetable", "calendar", "other"] as const;
export type DocKind = (typeof DOC_KINDS)[number];
export const isDocKind = (v: unknown): v is DocKind => typeof v === "string" && (DOC_KINDS as readonly string[]).includes(v);

export const KIND_LABEL: Record<DocKind, string> = {
  timetable: "Timetable", scheme: "Scheme of work", exam_timetable: "Exam timetable", calendar: "School calendar", other: "Other",
};

export const MAX_DOC_BYTES = 20 * 1024 * 1024;
export const DOC_TYPES: Record<string, string> = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
export const DOC_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp";

/** The file's type from its name, or null when it isn't a PDF or a picture. */
export function docMime(fileName: string): string | null {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return DOC_TYPES[ext] ?? null;
}

/** A title from the file's name when none is given: "SSS3 timetable.pdf" → "SSS3 timetable". */
export function docTitle(title: string, fileName: string): string {
  const t = title.replace(/\s+/g, " ").trim() || fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return t.slice(0, 120) || "Document";
}

/**
 * May this person upload this document? Admins: any class, or the whole school (classId null).
 * Teachers: only a class they teach in; a scheme of work for a subject only if they teach that subject there
 * (a class teacher may add any subject's).
 */
export function canUploadDoc(r: TeachRights, classId: string | null, kind: DocKind, subjectId: string | null): boolean {
  if (r.admin) return true;
  if (!classId) return false;
  if (kind === "scheme" && subjectId) return canTeach(r, classId, subjectId);
  return canSeeClass(r, classId);
}

/** Admins remove any document; a teacher removes what they uploaded, for a class they still teach. */
export function canRemoveDoc(r: TeachRights, doc: { class_id: string | null; created_by: string | null }, userId: string): boolean {
  if (r.admin) return true;
  return doc.created_by === userId && !!doc.class_id && canSeeClass(r, doc.class_id);
}

/** The file's place in storage: the school's own folder, then the class (or "school"). */
export function docPath(schoolId: string, classId: string | null, id: string, ext: string): string {
  return `${schoolId}/${classId ?? "school"}/${id}.${ext}`;
}

/** Is this a path we made for this school and class? */
export function docPathOk(path: string, schoolId: string, classId: string | null): boolean {
  return path.startsWith(`${schoolId}/${classId ?? "school"}/`) && !path.includes("..") && path.length <= 300;
}
