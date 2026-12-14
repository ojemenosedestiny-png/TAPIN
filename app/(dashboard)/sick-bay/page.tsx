import type { Metadata } from "next";
import { HeartPulse } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDate } from "@/lib/time";
import { AutoRefresh } from "@/components/dashboard/auto-refresh";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { AddVisit, NoteForm, VisitCard, type OpenVisit } from "./forms";

export const metadata: Metadata = { title: "Sick bay" };

const FROM: Record<string, string> = { tap: "tapped out of class", teacher: "sent by the teacher", nurse: "added here" };
const OUTCOME: Record<string, string> = { back_to_class: "Back to class", home: "Going home", other: "Left" };

type Row = {
  id: string; came_at: string; came_from: string; left_at: string | null; outcome: string | null; note: string | null; parent_told_at: string | null;
  students: { first_name: string; last_name: string } | null; classes: { name: string } | null;
};

/**
 * The sick bay list: who is there now, and today's visits. For school admins and the nurse. Read with the server key
 * and scoped to the school, because the nurse can't read student records directly (only the visits).
 */
export default async function SickBayPage() {
  const user = await requireSchoolArea("sick-bay");
  await requireFeature(user.schoolId, "class_mode");
  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).single();
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const today = localDate(new Date(), tz);
  const [{ data: visits }, { data: students }] = await Promise.all([
    db.from("sick_bay_visits").select("id, came_at, came_from, left_at, outcome, note, parent_told_at, students(first_name, last_name), classes(name)")
      .eq("school_id", user.schoolId).or(`left_at.is.null,date.eq.${today}`).order("came_at", { ascending: false }).limit(200),
    db.from("students").select("id, first_name, last_name, classes(name)").eq("school_id", user.schoolId).eq("status", "active").order("first_name").limit(3000),
  ]);
  const time = (iso: string) => new Date(iso).toLocaleTimeString("en-NG", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  const rows = (visits ?? []) as unknown as Row[];
  const name = (r: Row) => (r.students ? `${r.students.first_name} ${r.students.last_name}` : "A student");
  const open: OpenVisit[] = rows.filter((r) => !r.left_at).map((r) => ({
    id: r.id, child: name(r), className: r.classes?.name ?? null, came: time(r.came_at), from: FROM[r.came_from] ?? r.came_from, note: r.note,
  }));
  const done = rows.filter((r) => r.left_at);
  const list = (students ?? []).map((s) => ({ id: s.id as string, label: `${s.first_name} ${s.last_name}${(s.classes as unknown as { name: string } | null)?.name ? ` (${(s.classes as unknown as { name: string }).name})` : ""}` }));

  return (
    <>
      <AutoRefresh seconds={30} />
      <PageHeader title="Sick bay" description="Children who tapped out to the sick bay or were sent by their teacher. Add a note, then send them back to class or mark them going home (they still leave through the gate)." />

      <section aria-labelledby="now" className="space-y-4">
        <h2 id="now" className="text-base font-semibold text-ink">In the sick bay now{open.length ? ` (${open.length})` : ""}</h2>
        {open.length === 0
          ? <EmptyState icon={<HeartPulse className="size-7" aria-hidden />} title="Nobody in the sick bay" body="When a child taps out to the sick bay on a class reader, they appear here." />
          : open.map((v) => <VisitCard key={v.id} visit={v} />)}
      </section>

      <section aria-labelledby="add" className="surface mt-8 rounded-xl p-5 shadow-sm">
        <h2 id="add" className="mb-3 text-base font-semibold text-ink">A child came without tapping out</h2>
        <AddVisit students={list} />
      </section>

      {done.length > 0 && (
        <section aria-labelledby="earlier" className="surface mt-8 overflow-hidden rounded-xl">
          <h2 id="earlier" className="px-5 pb-2 pt-4 text-base font-semibold text-ink">Earlier today</h2>
          <ul className="divide-y divide-border">
            {done.map((r) => (
              <li key={r.id} className="grid gap-2 px-5 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] md:items-center">
                <div>
                  <p className="font-medium text-ink">{name(r)}{r.classes?.name && <span className="font-normal text-muted-foreground"> · {r.classes.name}</span>}</p>
                  <p className="text-xs tabular-nums text-muted-foreground">
                    {time(r.came_at)}–{time(r.left_at!)} · {OUTCOME[r.outcome ?? "other"]}{r.parent_told_at ? " · parents told" : ""}
                  </p>
                </div>
                <NoteForm id={r.id} note={r.note} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
