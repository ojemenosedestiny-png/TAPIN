import type { Metadata } from "next";
import { MessageSquareQuote } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { aiReady } from "@/lib/teacher-notes-server";
import { NoteCard, type PendingNote } from "./note-card";

export const metadata: Metadata = { title: "Teacher notes" };

type Row = {
  id: string; student_id: string; teacher_name: string; source: "voice" | "text"; transcript: string; draft: string; message: string | null;
  status: "pending" | "sent" | "declined"; decline_reason: string | null; created_at: string; decided_at: string | null;
  students: { first_name: string; last_name: string; classes: { name: string } | null } | null;
};

export default async function NotesPage() {
  const user = await requireSchoolArea("notes");
  await requireFeature(user.schoolId, "teacher_notes");
  const supabase = await createClient();
  const [{ data: school }, { data: pending }, { data: recent }] = await Promise.all([
    supabase.from("schools").select("name, timezone").eq("id", user.schoolId).single(),
    supabase.from("teacher_notes").select("id, student_id, teacher_name, source, transcript, draft, message, status, decline_reason, created_at, decided_at, students(first_name, last_name, classes(name))")
      .eq("status", "pending").order("created_at").limit(50),
    supabase.from("teacher_notes").select("id, student_id, teacher_name, source, transcript, draft, message, status, decline_reason, created_at, decided_at, students(first_name, last_name, classes(name))")
      .neq("status", "pending").order("decided_at", { ascending: false }).limit(30),
  ]);
  const tz = school?.timezone ?? "Africa/Lagos";
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const rows = (pending ?? []) as unknown as Row[];
  // How many parents each child has, so the admin knows the note will reach someone.
  const ids = [...new Set(rows.map((r) => r.student_id))];
  const { data: links } = ids.length ? await supabase.from("student_guardians").select("student_id").in("student_id", ids) : { data: [] as { student_id: string }[] };
  const parents = (id: string) => (links ?? []).filter((l) => l.student_id === id).length;
  const notes: PendingNote[] = rows.map((r) => ({
    id: r.id, child: r.students ? `${r.students.first_name} ${r.students.last_name}` : "A student", first: r.students?.first_name ?? "your child",
    className: r.students?.classes?.name ?? null, teacher: r.teacher_name, source: r.source, transcript: r.transcript, draft: r.draft,
    when: when(r.created_at), parents: parents(r.student_id),
  }));
  const ready = aiReady();

  return (
    <>
      <PageHeader title="Teacher notes" description="Teachers send a voice note or a message starting with &quot;Note&quot; to the TapIn WhatsApp number. TapIn drafts a short message to the parents; nothing is sent until you approve it." />

      {!ready.text && (
        <p className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950" role="status">
          Drafting isn&apos;t set up yet (ANTHROPIC_API_KEY), so teachers&apos; notes can&apos;t be prepared. Contact TapIn support.
        </p>
      )}
      {ready.text && !ready.voice && (
        <p className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950" role="status">
          Voice notes aren&apos;t set up yet (OPENAI_API_KEY). Teachers can still type a message starting with &quot;Note&quot;.
        </p>
      )}

      <section aria-labelledby="waiting" className="space-y-4">
        <h2 id="waiting" className="text-base font-semibold text-ink">Waiting for approval{notes.length ? ` (${notes.length})` : ""}</h2>
        {notes.length === 0 ? (
          <EmptyState icon={<MessageSquareQuote className="size-6" />} title="No notes waiting"
            body="When a teacher sends a note, the draft appears here for you to check, edit and send." />
        ) : notes.map((n) => <NoteCard key={n.id} note={n} school={school?.name ?? "School"} />)}
      </section>

      {(recent ?? []).length > 0 && (
        <section aria-labelledby="recent" className="mt-8 surface rounded-xl px-5 py-4">
          <h2 id="recent" className="text-base font-semibold text-ink">Recently dealt with</h2>
          <ul className="mt-2 divide-y divide-border text-sm">
            {((recent ?? []) as unknown as Row[]).map((r) => (
              <li key={r.id} className="py-3">
                <p className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <span className="font-medium text-ink">{r.students ? `${r.students.first_name} ${r.students.last_name}` : "A student"} <span className="font-normal text-muted-foreground">from {r.teacher_name}</span></span>
                  <span className="text-xs tabular-nums text-muted-foreground">{r.status === "sent" ? "Sent" : "Declined"} {r.decided_at ? when(r.decided_at) : ""}</span>
                </p>
                <p className="mt-1 text-muted-foreground">{r.status === "sent" ? r.message : r.decline_reason ? `Reason: ${r.decline_reason}` : "No reason given."}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
