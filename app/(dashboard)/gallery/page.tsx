import { isAdminRole } from "@/lib/auth/roles";
import type { Metadata } from "next";
import Link from "next/link";
import { Images, PlayCircle } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { AUDIENCE_LABEL, type Audience } from "@/lib/gallery";
import { galleryTeam, isGalleryEditor, keepMonths, staffLinks, teamCandidates } from "@/lib/gallery-server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { StatusPill } from "@/components/dashboard/status-pill";
import { roleLabel } from "@/lib/auth/roles";
import { AlbumForm } from "./album-form";
import { createAlbumAction } from "./actions";
import { ReportButtons, TeamForm } from "./parts";

export const metadata: Metadata = { title: "Albums" };

const date = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });

export default async function GalleryPage() {
  const user = await requireSchoolArea("gallery");
  await requireFeature(user.schoolId, "gallery");
  const db = createAdminClient();
  const me = { id: user.id, schoolId: user.schoolId, role: user.role };
  const admin = isAdminRole(user.role);
  if (!(await isGalleryEditor(db, me))) {
    return (
      <>
        <PageHeader title="Albums" />
        <EmptyState icon={<Images className="size-7" aria-hidden />} title="For the media team" body="Your director or school admin can add you to the media team on this page, so you can make albums for parents." />
      </>
    );
  }
  const [{ data: albums }, { data: classes }, reports, team] = await Promise.all([
    db.from("gallery_albums").select("id, title, event_date, audience, status, cover_item_id, expires_at, classes(name), gallery_items!gallery_items_album_id_fkey(id, kind, thumb_path)")
      .eq("school_id", user.schoolId).order("event_date", { ascending: false }).limit(120),
    db.from("classes").select("id, name").eq("school_id", user.schoolId).order("name"),
    admin ? db.from("gallery_reports").select("id, reason, created_at, gallery_items(thumb_path, gallery_albums!gallery_items_album_id_fkey(title))").eq("school_id", user.schoolId).is("reviewed_at", null).order("created_at").then((r) => r.data ?? []) : Promise.resolve([]),
    admin ? Promise.all([teamCandidates(db, user.schoolId), galleryTeam(db, user.schoolId), keepMonths(db, user.schoolId)]) : Promise.resolve(null),
  ]);
  type Row = { id: string; title: string; event_date: string; audience: Audience; status: string; cover_item_id: string | null; classes: { name: string } | null; gallery_items: { id: string; kind: string; thumb_path: string | null }[] };
  const rows = (albums ?? []) as unknown as Row[];
  const coverOf = (a: Row) => (a.gallery_items.find((i) => i.id === a.cover_item_id && i.thumb_path) ?? a.gallery_items.find((i) => i.thumb_path))?.thumb_path ?? null;
  const reportThumb = (r: (typeof reports)[number]) => (r.gallery_items as unknown as { thumb_path: string | null } | null)?.thumb_path ?? null;
  const links = await staffLinks(db, [...rows.map(coverOf), ...reports.map(reportThumb)].filter((p): p is string => !!p));

  return (
    <>
      <PageHeader title="Albums" description="Event photos and videos for parents: the whole school, one class, or only the parents of the children in them. Private to your school's parents." />

      {reports.length > 0 && (
        <section className="surface mb-6 rounded-2xl border border-amber-200 p-5 dark:border-amber-900" aria-labelledby="reported">
          <h2 id="reported" className="font-semibold text-ink">Reported by parents: hidden until you review</h2>
          <ul className="mt-3 divide-y divide-border">
            {reports.map((r) => {
              const thumb = reportThumb(r);
              const it = r.gallery_items as unknown as { gallery_albums: { title: string } | null } | null;
              return (
                <li key={r.id as string} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                  {thumb && links.get(thumb) ? <img src={links.get(thumb)} alt="" className="size-14 rounded-lg object-cover" /> : <span className="size-14 rounded-lg bg-muted" />}
                  <span className="min-w-0 flex-1"><span className="text-ink">{it?.gallery_albums?.title ?? "An album"}</span>
                    <span className="block text-xs text-muted-foreground">&ldquo;{r.reason as string}&rdquo;</span></span>
                  <ReportButtons reportId={r.id as string} />
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <section aria-labelledby="albums-h">
          <h2 id="albums-h" className="mb-3 font-semibold text-ink">Your albums</h2>
          {rows.length === 0 ? <EmptyState icon={<Images className="size-7" aria-hidden />} title="No albums yet" body="Make one for your next event: sports day, a trip, prize giving, the Christmas carol service." /> : (
            <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              {rows.map((a) => {
                const cover = coverOf(a);
                const videos = a.gallery_items.filter((i) => i.kind === "video").length;
                return (
                  <li key={a.id}>
                    <Link href={`/gallery/${a.id}`} className="group block overflow-hidden rounded-2xl border border-border bg-card shadow-sm transition-shadow hover:shadow-md">
                      <span className="relative block aspect-[4/3] bg-muted">
                        {cover && links.get(cover) ? <img src={links.get(cover)} alt="" className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" /> : <Images aria-hidden className="absolute inset-0 m-auto size-8 text-muted-foreground" />}
                        <span className="absolute left-2 top-2"><StatusPill tone={a.status === "published" ? "green" : "slate"}>{a.status === "published" ? "Published" : "Draft"}</StatusPill></span>
                      </span>
                      <span className="block p-3">
                        <span className="line-clamp-1 block font-semibold text-ink">{a.title}</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">{date(a.event_date)} · {a.gallery_items.length} item{a.gallery_items.length === 1 ? "" : "s"}{videos ? <> · <PlayCircle aria-label="videos" className="inline size-3" /> {videos}</> : null}</span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">{a.audience === "class" ? a.classes?.name ?? "A class" : AUDIENCE_LABEL[a.audience]}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="space-y-6">
          <section className="surface rounded-2xl p-6 shadow-sm" aria-labelledby="new-h">
            <h2 id="new-h" className="mb-4 font-semibold text-ink">New album</h2>
            <AlbumForm action={createAlbumAction} classes={(classes ?? []) as { id: string; name: string }[]} submit="Make the album" />
          </section>
          {team && (
            <section className="surface rounded-2xl p-6 shadow-sm" aria-labelledby="team-h">
              <h2 id="team-h" className="font-semibold text-ink">Media team</h2>
              <p className="mb-4 mt-1 text-sm text-muted-foreground">Directors and school admins can always make albums. Add the staff who take photos at events.</p>
              <TeamForm candidates={team[0].map((c) => ({ ...c, role: roleLabel(c.role as never) }))} team={team[1]} keepMonths={team[2]} />
            </section>
          )}
        </div>
      </div>
    </>
  );
}
