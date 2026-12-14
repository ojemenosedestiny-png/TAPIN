import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { MOMENTS_BUCKET } from "@/lib/moments";
import { editableMoment, taggableChildren } from "@/lib/moments-server";
import { Tagger } from "./tagger";

export const metadata: Metadata = { title: "Tag a Moment" };

/** Tagging, for the teacher who took it (or a school admin), while the unblurred original is still kept. */
export default async function MomentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const user = await requireSchoolArea("moments");
  await requireFeature(user.schoolId, "moments");
  const db = createAdminClient();
  const m = await editableMoment(db, { id: user.id, schoolId: user.schoolId, role: user.role }, id);
  if (!m) notFound();
  const back = <Link href="/moments" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" /> Moments</Link>;
  if (!m.original_path) {
    return <>{back}<p className="surface rounded-xl p-6 text-sm text-ink">Tags can be changed for 24 hours after the photo is taken. The unblurred photo has now been deleted.</p></>;
  }
  const [{ data: signed }, kids, { data: tags }] = await Promise.all([
    db.storage.from(MOMENTS_BUCKET).createSignedUrl(m.original_path as string, 300),
    taggableChildren(db, user.schoolId, m.class_id as string),
    db.from("moment_tags").select("student_id, x, y, r").eq("moment_id", id),
  ]);
  if (!signed?.signedUrl) notFound();
  return (
    <>
      {back}
      <h1 className="mb-4 font-heading text-2xl font-semibold text-ink">Tag the children</h1>
      <Tagger id={id} src={signed.signedUrl} width={m.width as number} height={m.height as number} shared={m.status !== "draft"}
        kids={kids.map((k) => ({ id: k.id, name: k.name, consent: k.consent }))} caption={(m.caption as string | null) ?? ""}
        initial={(tags ?? []).map((t) => ({ studentId: t.student_id as string, x: Number(t.x), y: Number(t.y), r: Number(t.r) }))} />
    </>
  );
}
