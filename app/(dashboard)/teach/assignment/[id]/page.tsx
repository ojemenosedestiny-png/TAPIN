import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { STATE_LABEL, STATE_TONE, canTeach, markText, type AssignmentState } from "@/lib/assignments";
import { assignmentById, assignmentRoster, fileLinks } from "@/lib/assignments-server";
import { teachRights } from "@/lib/teach-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { FileList } from "@/components/assignments/file-list";
import { removeAssignmentAction } from "../../actions";
import { MarkForm } from "./mark-form";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Assignment" };

const when = (iso: string, tz: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });

export default async function AssignmentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ show?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const user = await requireSchoolArea("teach");
  await requireFeature(user.schoolId, "teacher_portal");
  const db = createAdminClient();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [a, rights, { data: school }] = await Promise.all([
    assignmentById(db, user.schoolId, id), teachRights(db, user), db.from("schools").select("timezone").eq("id", user.schoolId).single(),
  ]);
  if (!a || !canTeach(rights, a.class_id, a.subject_id)) notFound();
  const tz = school?.timezone ?? "Africa/Lagos";
  const { files, roster } = await assignmentRoster(db, a, user.schoolId);
  const links = await fileLinks(db, user.schoolId, [...files.map((f) => f.path), ...roster.flatMap((r) => r.submission?.files.map((f) => f.path) ?? [])]);
  const count = (s: AssignmentState[]) => roster.filter((r) => s.includes(r.state)).length;
  const filter = sp.show === "todo" ? "todo" : sp.show === "missing" ? "missing" : "all";
  const shown = roster.filter((r) => filter === "all" || (filter === "todo" ? r.state === "handed_in" || r.state === "late" : r.state === "open" || r.state === "overdue"));
  const order: Record<AssignmentState, number> = { late: 0, handed_in: 0, marked: 1, overdue: 2, open: 2 };
  shown.sort((x, y) => order[x.state] - order[y.state] || x.name.localeCompare(y.name));

  return (
    <>
      <Link href={`/teach/class/${a.class_id}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> {a.class_name}</Link>
      <PageHeader title={a.title} description={`${a.subject} · ${a.class_name} · due ${when(a.due_at, tz)}${a.max_mark ? ` · out of ${a.max_mark}` : ""}`}>
        <ConfirmDelete action={removeAssignmentAction} id={a.id} label="Remove" title="Remove this assignment?" body="Students and parents will no longer see it, and the files handed in are deleted." afterHref={`/teach/class/${a.class_id}`} />
      </PageHeader>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section aria-labelledby="work-h" className="order-2 lg:order-1">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 id="work-h" className="font-semibold text-ink">Students</h2>
            <nav aria-label="Show" className="flex gap-1 rounded-lg bg-muted p-1 text-sm">
              {([["all", `All ${roster.length}`], ["todo", `To mark ${count(["handed_in", "late"])}`], ["missing", `Not handed in ${count(["open", "overdue"])}`]] as const).map(([k, label]) => (
                <Link key={k} href={`/teach/assignment/${a.id}${k === "all" ? "" : `?show=${k}`}`} aria-current={filter === k ? "page" : undefined}
                  className={cn("rounded-md px-2.5 py-1", filter === k ? "bg-card font-medium text-ink shadow-xs" : "text-muted-foreground hover:text-ink")}>{label}</Link>
              ))}
            </nav>
          </div>
          {shown.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">Nobody here.</p> : (
            <ul className="space-y-3">
              {shown.map((r) => (
                <li key={r.studentId} className="surface rounded-xl p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium text-ink">{r.name}</p>
                    <span className="flex items-center gap-2">
                      {r.submission?.mark != null && <span className="text-sm font-semibold tabular-nums text-ink">{markText(r.submission.mark, a.max_mark)}</span>}
                      <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", STATE_TONE[r.state])}>{STATE_LABEL[r.state]}</span>
                    </span>
                  </div>
                  {r.submission && (
                    <div className="mt-2 space-y-3">
                      <p className="text-xs text-muted-foreground">Handed in {when(r.submission.submitted_at, tz)}</p>
                      {r.submission.body && <p className="whitespace-pre-line rounded-lg bg-muted/50 p-3 text-sm text-ink">{r.submission.body}</p>}
                      <FileList files={r.submission.files} links={links} />
                      <MarkForm assignmentId={a.id} submissionId={r.submission.id} maxMark={a.max_mark} mark={r.submission.mark} feedback={r.submission.feedback} marked={!!r.submission.marked_at} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        <aside className="order-1 space-y-4 lg:order-2">
          <section className="surface rounded-xl p-5">
            <dl className="grid grid-cols-3 gap-2 text-center">
              <div><dt className="text-xs text-muted-foreground">Handed in</dt><dd className="text-xl font-semibold tabular-nums text-ink">{count(["handed_in", "late", "marked"])}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Marked</dt><dd className="text-xl font-semibold tabular-nums text-ink">{count(["marked"])}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Late</dt><dd className="text-xl font-semibold tabular-nums text-ink">{roster.filter((r) => r.submission && new Date(r.submission.submitted_at) > new Date(a.due_at)).length}</dd></div>
            </dl>
          </section>
          <section className="surface rounded-xl p-5">
            <h2 className="text-sm font-semibold text-ink">Instructions</h2>
            <p className="mt-2 whitespace-pre-line text-sm text-ink">{a.instructions ?? "No written instructions."}</p>
            {files.length > 0 && <div className="mt-3"><FileList files={files} links={links} /></div>}
            <p className="mt-3 text-xs text-muted-foreground">Set {when(a.created_at, tz)}{a.teacher ? ` by ${a.teacher}` : ""}</p>
          </section>
        </aside>
      </div>
    </>
  );
}
