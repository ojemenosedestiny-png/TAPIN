import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { AUDIENCE_LABEL } from "@/lib/gallery";
import { editableAlbum, noPhotoChildren, staffLinks, taggable } from "@/lib/gallery-server";
import { StatusPill } from "@/components/dashboard/status-pill";
import { AlbumForm } from "../album-form";
import { updateAlbumAction } from "../actions";
import { Uploader } from "./uploader";
import { ItemGrid } from "./items";
import { PublishPanel } from "./publish";

export const metadata: Metadata = { title: "Album" };

export default async function AlbumPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const user = await requireSchoolArea("gallery");
  await requireFeature(user.schoolId, "gallery");
  const db = createAdminClient();
  const a = await editableAlbum(db, { id: user.id, schoolId: user.schoolId, role: user.role }, id);
  if (!a) notFound();
  const scopeClass = a.audience === "class" ? a.class_id : null;
  const [{ data: items }, { data: classes }, kids, noPhotos, { data: school }] = await Promise.all([
    db.from("gallery_items").select("id, kind, path, thumb_path, caption, hidden_at, width, height, gallery_tags(student_id)").eq("album_id", a.id).order("sort").order("created_at"),
    db.from("classes").select("id, name").eq("school_id", user.schoolId).order("name"),
    taggable(db, user.schoolId, scopeClass),
    a.audience === "tagged" ? Promise.resolve(null) : noPhotoChildren(db, user.schoolId, scopeClass),
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
  ]);
  const list = (items ?? []).map((i) => ({
    id: i.id as string, kind: i.kind as "photo" | "video", path: i.path as string, thumb: i.thumb_path as string | null, caption: i.caption as string | null,
    hidden: !!i.hidden_at, tags: ((i.gallery_tags as unknown as { student_id: string }[]) ?? []).map((t) => t.student_id),
  }));
  const links = await staffLinks(db, [...list.map((i) => i.thumb), ...list.filter((i) => i.kind === "video").map((i) => i.path)].filter((p): p is string => !!p));
  const className = (classes ?? []).find((c) => c.id === a.class_id)?.name as string | undefined;
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const until = a.expires_at ? new Date(a.expires_at).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric", timeZone: tz }) : null;

  return (
    <>
      <Link href="/gallery" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Albums</Link>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <span aria-hidden className="mb-3 block h-1 w-10 rounded-full bg-duo" />
          <h1 className="font-heading text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">{a.title}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <StatusPill tone={a.status === "published" ? "green" : "slate"}>{a.status === "published" ? "Published" : "Draft"}</StatusPill>
            {a.audience === "class" ? `Shared with ${className ?? "one class"}` : AUDIENCE_LABEL[a.audience]}
            {" · "}{a.allow_download ? "Downloads on" : "Downloads off"}
            {until && <> · kept until {until}</>}
          </p>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="space-y-6">
          <section className="surface rounded-2xl p-5 shadow-sm" aria-labelledby="add-h">
            <h2 id="add-h" className="mb-3 font-semibold text-ink">Add photos and videos</h2>
            <Uploader albumId={a.id} />
          </section>
          <section aria-labelledby="items-h">
            <h2 id="items-h" className="mb-3 font-semibold text-ink">In this album <span className="font-normal text-muted-foreground">({list.length})</span></h2>
            <ItemGrid albumId={a.id} coverId={a.cover_item_id} tagged={a.audience === "tagged"}
              items={list.map((i) => ({ id: i.id, kind: i.kind, caption: i.caption, hidden: i.hidden, tags: i.tags, thumb: i.thumb ? links.get(i.thumb) ?? null : null, src: i.kind === "video" ? links.get(i.path) ?? null : null }))}
              kids={kids} />
          </section>
        </div>
        <div className="space-y-6">
          <PublishPanel albumId={a.id} published={a.status === "published"} audience={a.audience} count={list.filter((i) => !i.hidden).length}
            taggedCount={list.filter((i) => i.tags.length).length} noPhotos={noPhotos} />
          <section className="surface rounded-2xl p-6 shadow-sm" aria-labelledby="details-h">
            <h2 id="details-h" className="mb-4 font-semibold text-ink">Album details</h2>
            <AlbumForm action={updateAlbumAction.bind(null, a.id)} classes={(classes ?? []) as { id: string; name: string }[]} locked={a.status === "published"} submit="Save details"
              values={{ title: a.title, note: a.note, event_date: a.event_date, audience: a.audience, class_id: a.class_id, allow_download: a.allow_download }} />
          </section>
        </div>
      </div>
    </>
  );
}
