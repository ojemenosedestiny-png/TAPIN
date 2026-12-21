import { isAdminRole } from "@/lib/auth/roles";
import type { Metadata } from "next";
import Link from "next/link";
import { Camera } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { PLACE_LABEL, type MomentPlace } from "@/lib/moments";
import { momentClasses, momentsSettings } from "@/lib/moments-server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { StatusPill } from "@/components/dashboard/status-pill";
import { TakeMomentForm } from "./take-form";
import { ReviewButtons } from "./review";

export const metadata: Metadata = { title: "Moments" };

export default async function MomentsPage() {
  const user = await requireSchoolArea("moments");
  await requireFeature(user.schoolId, "moments");
  const db = createAdminClient();
  const admin = isAdminRole(user.role);
  const [classes, settings, { data: school }] = await Promise.all([
    momentClasses(db, { id: user.id, schoolId: user.schoolId, role: user.role }),
    momentsSettings(db, user.schoolId),
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
  ]);
  let q = db.from("moments").select("id, date, place, caption, status, created_at, original_path, expires_at, classes(name), moment_tags(student_id)").eq("school_id", user.schoolId).order("created_at", { ascending: false }).limit(60);
  if (!admin) q = q.eq("taken_by", user.id);
  const [{ data: rows }, { data: reports }] = await Promise.all([
    q,
    admin ? db.from("moment_reports").select("id, moment_id, reason, created_at, moments(date, place, classes(name))").eq("school_id", user.schoolId).is("reviewed_at", null).order("created_at") : Promise.resolve({ data: [] }),
  ]);
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

  return (
    <>
      <PageHeader title="Moments" description={`A few photos a day (${settings.perClassPerDay} per class at most). Tap each child's face to tag them: each family sees only their own child clearly, everyone else blurred. No live video, no face recognition.`} />

      {(reports ?? []).length > 0 && (
        <section className="surface mb-6 rounded-xl border border-amber-200 p-5" aria-labelledby="reported">
          <h2 id="reported" className="font-semibold text-ink">Reported by parents: hidden until you review</h2>
          <ul className="mt-3 divide-y divide-border">
            {(reports ?? []).map((r) => {
              const m = r.moments as unknown as { date: string; place: MomentPlace; classes: { name: string } | null } | null;
              return (
                <li key={r.id as string} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                  <span><span className="text-ink">{m?.classes?.name ?? "A class"} · {m ? PLACE_LABEL[m.place] : ""} · {m?.date}</span>
                    <span className="block text-xs text-muted-foreground">&ldquo;{r.reason as string}&rdquo; · {when(r.created_at as string)}</span></span>
                  <ReviewButtons reportId={r.id as string} />
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {classes.length > 0 ? (
        <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby="take">
          <h2 id="take" className="mb-4 font-semibold text-ink">Take a Moment</h2>
          <TakeMomentForm classes={classes} />
        </section>
      ) : (
        <p className="surface rounded-xl p-5 text-sm text-muted-foreground">
          {admin ? "Your school's setting lets teachers take Moments. Change who can in Settings → Moments." : "You can take Moments for your own classes. Ask your school admin to set you as a class teacher or add your classes on the Lessons page."}
        </p>
      )}

      <section className="mt-8" aria-labelledby="recent">
        <h2 id="recent" className="mb-3 font-semibold text-ink">{admin ? "Recent Moments" : "Your Moments"}</h2>
        {(rows ?? []).length === 0 ? <EmptyState icon={<Camera className="size-7" aria-hidden />} title="No Moments yet" body="Photos you share appear in each tagged child's day for their parents." /> : (
          <ul className="surface divide-y divide-border overflow-hidden rounded-xl">
            {(rows ?? []).map((m) => {
              const tagged = ((m.moment_tags as unknown as unknown[]) ?? []).length;
              const editable = !!m.original_path;
              const body = (
                <>
                  <span className="text-sm text-ink">{(m.classes as unknown as { name: string } | null)?.name ?? "A class"} · {PLACE_LABEL[m.place as MomentPlace]}{m.caption ? ` · ${m.caption}` : ""}</span>
                  <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    {when(m.created_at as string)} · {tagged} tagged
                    <StatusPill tone={m.status === "shared" ? "green" : m.status === "hidden" ? "amber" : "slate"}>{m.status === "shared" ? "Shared" : m.status === "hidden" ? "Hidden" : "Draft"}</StatusPill>
                  </span>
                </>
              );
              return (
                <li key={m.id as string}>
                  {editable ? <Link href={`/moments/${m.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-muted/50">{body}</Link>
                    : <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">{body}</div>}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
