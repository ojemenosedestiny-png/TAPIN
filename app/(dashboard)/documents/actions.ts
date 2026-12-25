"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import type { ActionState } from "@/components/forms/field";
import { teachRights } from "@/lib/teach-server";
import { MAX_DOC_BYTES, canRemoveDoc, canUploadDoc, docMime, docPath, docPathOk, docTitle, isDocKind, type DocKind } from "@/lib/class-documents";
import { DOC_BUCKET, documentById } from "@/lib/class-documents-server";

const uuid = z.uuid();
const NOT_YOURS = "You can only add documents for the classes (and subjects) you teach. Admins add whole-school documents.";

export type DocMeta = { kind: string; classId: string; subjectId: string; termId: string; title: string };

async function ctx() {
  const user = await requireSchoolArea("documents");
  await requireFeature(user.schoolId, "teacher_portal");
  const db = createAdminClient();
  return { user, db, rights: await teachRights(db, user) };
}

/** The upload's details, checked: the class, subject and term are this school's, and this person may add it. */
async function checked(meta: DocMeta) {
  const c = await ctx();
  const kind = isDocKind(meta.kind) ? meta.kind : null;
  if (!kind) return { error: "Choose what kind of document it is." } as const;
  const classId = meta.classId ? (uuid.safeParse(meta.classId).success ? meta.classId : undefined) : null;
  const subjectId = meta.subjectId ? (uuid.safeParse(meta.subjectId).success ? meta.subjectId : undefined) : null;
  const termId = meta.termId ? (uuid.safeParse(meta.termId).success ? meta.termId : undefined) : null;
  if (classId === undefined || subjectId === undefined || termId === undefined) return { error: "Could not save. Please try again." } as const;
  const [cls, subj, term] = await Promise.all([
    classId ? c.db.from("classes").select("id").eq("id", classId).eq("school_id", c.user.schoolId).maybeSingle() : Promise.resolve({ data: true }),
    subjectId ? c.db.from("subjects").select("id").eq("id", subjectId).eq("school_id", c.user.schoolId).maybeSingle() : Promise.resolve({ data: true }),
    termId ? c.db.from("academic_terms").select("id").eq("id", termId).eq("school_id", c.user.schoolId).maybeSingle() : Promise.resolve({ data: true }),
  ]);
  if (!cls.data || !subj.data || !term.data) return { error: "Could not save. Please try again." } as const;
  if (!canUploadDoc(c.rights, classId, kind, subjectId)) return { error: NOT_YOURS } as const;
  return { ...c, kind: kind as DocKind, classId, subjectId: kind === "scheme" ? subjectId : null, termId };
}

/** Step 1: a one-time link the browser sends the file to directly (up to 20 MB). */
export async function startDocumentUpload(meta: DocMeta, fileName: string, size: number): Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }> {
  const v = await checked(meta);
  if ("error" in v) return { ok: false, error: v.error as string };
  if (!docMime(fileName)) return { ok: false, error: "Upload a PDF or a picture (JPG, PNG or WebP)." };
  if (!Number.isFinite(size) || size <= 0 || size > MAX_DOC_BYTES) return { ok: false, error: "Files can be up to 20 MB." };
  const ext = fileName.toLowerCase().split(".").pop() as string;
  const { data, error } = await v.db.storage.from(DOC_BUCKET).createSignedUploadUrl(docPath(v.user.schoolId, v.classId, randomUUID(), ext));
  if (error || !data) return { ok: false, error: "Could not start the upload. Please try again." };
  return { ok: true, path: data.path, token: data.token };
}

/** Step 2: the file arrived; record it. */
export async function finishDocumentUpload(meta: DocMeta, path: string, fileName: string): Promise<ActionState> {
  const v = await checked(meta);
  if ("error" in v) return { errors: { _form: v.error as string } };
  if (!docPathOk(path, v.user.schoolId, v.classId)) return { errors: { _form: "Could not save. Please try again." } };
  const { data: info, error: infoErr } = await v.db.storage.from(DOC_BUCKET).info(path);
  const mime = docMime(path);
  if (infoErr || !info?.size || !mime) return { errors: { _form: "The file didn't arrive. Please try again." } };
  const { data, error } = await v.db.from("class_documents").insert({
    school_id: v.user.schoolId, kind: v.kind, class_id: v.classId, subject_id: v.subjectId, term_id: v.termId,
    title: docTitle(meta.title, fileName), path, mime, size_bytes: info.size, created_by: v.user.id,
  }).select("id").single();
  if (error || !data) {
    console.error("class document insert", error?.code);
    await v.db.storage.from(DOC_BUCKET).remove([path]);
    return { errors: { _form: "Could not save. Please try again." } };
  }
  await writeAudit({ schoolId: v.user.schoolId, actorId: v.user.id, action: "document.add", entity: "class_documents", entityId: data.id, details: { kind: v.kind, class: v.classId ?? "whole school" } });
  revalidatePath("/documents");
  return { ok: "Document uploaded." };
}

export async function removeDocument(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const id = String(fd.get("id") ?? "");
  const { user, db, rights } = await ctx();
  if (!uuid.safeParse(id).success) return { errors: { _form: "Could not remove it. Please try again." } };
  const doc = await documentById(db, user.schoolId, id);
  if (!doc) return { errors: { _form: "Could not remove it. Please try again." } };
  if (!canRemoveDoc(rights, doc, user.id)) return { errors: { _form: "Only an admin, or the teacher who uploaded it, can remove this." } };
  const { error } = await db.from("class_documents").delete().eq("id", id).eq("school_id", user.schoolId);
  if (error) return { errors: { _form: "Could not remove it. Please try again." } };
  await db.storage.from(DOC_BUCKET).remove([doc.path]);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "document.remove", entity: "class_documents", entityId: id, details: { kind: doc.kind } });
  revalidatePath("/documents");
  return { ok: "Removed." };
}
