/**
 * Class documents on the server. Every read and write is here, with the service key, after the caller is checked:
 * staff see the school's documents; a student sees their class's and the whole school's; a parent the same for
 * each of their children. Files open through links that last 10 minutes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DocKind } from "@/lib/class-documents";

type Db = SupabaseClient;

export const DOC_BUCKET = "school-documents";

export type ClassDocument = {
  id: string; kind: DocKind; title: string; mime: string; size_bytes: number; created_at: string; created_by: string | null;
  class_id: string | null; subject_id: string | null; term_id: string | null;
  class_name: string | null; subject_name: string | null; term_name: string | null; uploader: string | null;
  url: string | null;
};

type Row = {
  id: string; kind: DocKind; title: string; path: string; mime: string; size_bytes: number; created_at: string; created_by: string | null;
  class_id: string | null; subject_id: string | null; term_id: string | null; classes: { name: string } | null; subjects: { name: string } | null; academic_terms: { name: string } | null; users: { name: string | null } | null;
};

const SELECT = "id, kind, title, path, mime, size_bytes, created_at, created_by, class_id, subject_id, term_id, classes(name), subjects(name), academic_terms(name), users(name)";

async function withLinks(db: Db, schoolId: string, rows: Row[]): Promise<ClassDocument[]> {
  const paths = [...new Set(rows.map((r) => r.path).filter((p) => p.startsWith(`${schoolId}/`)))];
  const links = new Map<string, string>();
  for (let i = 0; i < paths.length; i += 100) {
    const { data } = await db.storage.from(DOC_BUCKET).createSignedUrls(paths.slice(i, i + 100), 600);
    for (const s of data ?? []) if (s.path && s.signedUrl) links.set(s.path, s.signedUrl);
  }
  return rows.map((r) => ({
    id: r.id, kind: r.kind, title: r.title, mime: r.mime, size_bytes: r.size_bytes, created_at: r.created_at, created_by: r.created_by,
    class_id: r.class_id, subject_id: r.subject_id, term_id: r.term_id, class_name: r.classes?.name ?? null, subject_name: r.subjects?.name ?? null, term_name: r.academic_terms?.name ?? null,
    uploader: r.users?.name ?? null, url: links.get(r.path) ?? null,
  }));
}

/** The school's documents for staff, newest first. A class filter keeps that class's and the whole school's. */
export async function schoolDocuments(db: Db, schoolId: string, o: { classId?: string | null; kind?: DocKind | null } = {}): Promise<ClassDocument[]> {
  let q = db.from("class_documents").select(SELECT).eq("school_id", schoolId).order("created_at", { ascending: false }).limit(300);
  if (o.classId) q = q.or(`class_id.eq.${o.classId},class_id.is.null`);
  if (o.kind) q = q.eq("kind", o.kind);
  const { data, error } = await q;
  if (error) { console.error("class documents", error.code); return []; }
  return withLinks(db, schoolId, (data ?? []) as unknown as Row[]);
}

/** What a student (or their parent) sees: their class's documents and the whole school's. */
export async function documentsForClass(db: Db, schoolId: string, classId: string | null): Promise<ClassDocument[]> {
  let q = db.from("class_documents").select(SELECT).eq("school_id", schoolId).order("created_at", { ascending: false }).limit(100);
  q = classId ? q.or(`class_id.eq.${classId},class_id.is.null`) : q.is("class_id", null);
  const { data, error } = await q;
  if (error) { console.error("class documents", error.code); return []; }
  return withLinks(db, schoolId, (data ?? []) as unknown as Row[]);
}

/** One document of this school (for removing or reading it), or null. */
export type DocumentRow = {
  id: string; class_id: string | null; subject_id: string | null; term_id: string | null; created_by: string | null;
  path: string; kind: DocKind; title: string; mime: string; size_bytes: number;
};
export async function documentById(db: Db, schoolId: string, id: string): Promise<DocumentRow | null> {
  const { data } = await db.from("class_documents").select("id, class_id, subject_id, term_id, created_by, path, kind, title, mime, size_bytes").eq("id", id).eq("school_id", schoolId).maybeSingle();
  return (data as DocumentRow | null) ?? null;
}
