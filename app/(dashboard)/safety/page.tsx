import type { Metadata } from "next";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { requireSafetyPerson } from "@/lib/safety-guard";
import { listHelpRequests } from "@/lib/safety-server";
import { listIncidents } from "@/lib/incidents-server";
import { listWellbeingFlags } from "@/lib/wellbeing-server";
import { HELP_WORD_LABEL, INCIDENT_LABEL, SIGN_LABEL } from "@/lib/safety";
import { AutoRefresh } from "@/components/dashboard/auto-refresh";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { StatusPill } from "@/components/dashboard/status-pill";

export const metadata: Metadata = { title: "Safety" };

/** Help requests for the safety leads and the principal. Opening the page is recorded in the safety audit. */
export default async function SafetyPage() {
  const { user, role, db } = await requireSafetyPerson();
  const [{ data: school }, rows, incidents, flags] = await Promise.all([
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    listHelpRequests(db, user.schoolId, user.id),
    listIncidents(db, user.schoolId, user.id),
    listWellbeingFlags(db, user.schoolId, user.id),
  ]);
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const open = rows.filter((r) => r.status !== "closed");
  const closed = rows.filter((r) => r.status === "closed");

  return (
    <>
      <AutoRefresh seconds={30} />
      <PageHeader title="Safety" description="Help requests from children. Only the school's safety leads and principal can see this page, and every view is recorded. Talk to the child first; the parents are told only if you decide to." >
        {role === "principal" && <Link href="/safety/audit" className="text-sm font-medium text-brand hover:underline">Safety audit</Link>}
      </PageHeader>

      <section aria-labelledby="open" className="space-y-3">
        <h2 id="open" className="text-base font-semibold text-ink">Waiting{open.length ? ` (${open.length})` : ""}</h2>
        {open.length === 0
          ? <EmptyState icon={<ShieldAlert className="size-7" aria-hidden />} title="No open help requests" body={'When a child presses "I need to talk" on a class reader or the gate kiosk, it appears here and the safety leads get a WhatsApp.'} />
          : (
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {open.map((r) => (
                <li key={r.id}>
                  <Link href={`/safety/help/${r.id}`} className="surface block rounded-xl p-5 shadow-sm hover:ring-1 hover:ring-brand/40">
                    <div className="flex items-start justify-between gap-3">
                      <p className="font-semibold text-ink">{r.child}{r.className && <span className="font-normal text-muted-foreground"> · {r.className}</span>}</p>
                      <StatusPill tone={r.status === "new" ? "red" : "amber"}>{r.status === "new" ? "Not opened" : "Open"}</StatusPill>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{when(r.created_at)} · {r.place ?? "TapIn"}{r.escalated_at ? " · sent to the principal" : ""}</p>
                    {r.word && <p className="mt-2 text-sm text-ink">&ldquo;{HELP_WORD_LABEL[r.word]}&rdquo;</p>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </section>

      <section aria-labelledby="incidents" className="surface mt-8 overflow-hidden rounded-xl">
        <h2 id="incidents" className="px-5 pb-2 pt-4 text-base font-semibold text-ink">Incidents reported by teachers</h2>
        {incidents.length === 0 ? <p className="px-5 pb-4 text-sm text-muted-foreground">None yet. Teachers report them from Report an incident, or on the class reader.</p> : (
          <ul className="divide-y divide-border">
            {incidents.map((i) => {
              const calls = i.people.filter((p) => p.callRequestedAt).length;
              return (
                <li key={i.id}>
                  <Link href={`/safety/incidents/${i.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-muted/50">
                    <span className="text-sm text-ink">{INCIDENT_LABEL[i.type]} · {i.place} · {i.people.length} child{i.people.length === 1 ? "" : "ren"}</span>
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      {when(i.happenedAt)}
                      {calls > 0 && <StatusPill tone="amber">{calls} want{calls === 1 ? "s" : ""} a call</StatusPill>}
                      <StatusPill tone={i.status === "open" ? "red" : "slate"}>{i.status === "open" ? "Open" : "Closed"}</StatusPill>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="flags" className="surface mt-8 overflow-hidden rounded-xl">
        <h2 id="flags" className="px-5 pt-4 text-base font-semibold text-ink">Pattern changes</h2>
        <p className="px-5 pb-2 text-sm text-muted-foreground">Two or more early warning signs in a week. The class teacher got a quiet note to check in (without these details); parents aren&apos;t told.</p>
        {flags.length === 0 ? <p className="px-5 pb-4 text-sm text-muted-foreground">None.</p> : (
          <ul className="divide-y divide-border">
            {flags.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                <span>
                  <Link href={`/safety/child/${f.studentId}`} className="font-medium text-ink hover:underline">{f.child}{f.className ? ` · ${f.className}` : ""}</Link>
                  <span className="block text-xs text-muted-foreground">{f.signs.map((s) => SIGN_LABEL[s]).join(" · ")}</span>
                </span>
                <span className="text-xs text-muted-foreground">
                  Week of {new Date(`${f.week}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: "UTC" })} ·{" "}
                  {f.answer === "raised" ? <StatusPill tone="amber">Raised by {f.answeredBy ?? "the teacher"}</StatusPill> : f.answer === "checked_fine" ? `checked, fine (${f.answeredBy ?? "teacher"})` : f.hasTeacher ? "waiting for the class teacher" : "no class teacher login: please check in"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {closed.length > 0 && (
        <section aria-labelledby="closed" className="surface mt-8 overflow-hidden rounded-xl">
          <h2 id="closed" className="px-5 pb-2 pt-4 text-base font-semibold text-ink">Closed</h2>
          <ul className="divide-y divide-border">
            {closed.map((r) => (
              <li key={r.id}>
                <Link href={`/safety/help/${r.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-muted/50">
                  <span className="text-sm text-ink">{r.child}{r.className ? ` · ${r.className}` : ""}</span>
                  <span className="text-xs text-muted-foreground">{when(r.created_at)} · parents {r.parent_told ? "told" : "not told"}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
