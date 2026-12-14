import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, PhoneCall } from "lucide-react";
import { requireSafetyPerson } from "@/lib/safety-guard";
import { openIncident } from "@/lib/incidents-server";
import { INCIDENT_LABEL, ROLE_LABEL, incidentNotice } from "@/lib/safety";
import { CloseIncidentForm, NoticeForm } from "./forms";

export const metadata: Metadata = { title: "Incident" };

export default async function IncidentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, db } = await requireSafetyPerson();
  const inc = await openIncident(db, user.schoolId, id, user.id);
  if (!inc) notFound();
  const [{ data: school }, { data: settings }] = await Promise.all([
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    db.from("safety_settings").select("incident_affected_template, incident_involved_template").eq("school_id", user.schoolId).maybeSingle(),
  ]);
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: tz, weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
  const tpl = { affected: (settings?.incident_affected_template as string) ?? "", involved: (settings?.incident_involved_template as string) ?? "" };

  return (
    <>
      <Link href="/safety" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" /> Safety</Link>
      <div className="surface rounded-xl p-6 shadow-sm">
        <h1 className="font-heading text-2xl font-semibold text-ink">{INCIDENT_LABEL[inc.type]} · {inc.place}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{when(inc.happenedAt)} · reported by {inc.reporter ?? "a teacher"} {inc.source === "class_reader" ? "on a class reader" : "on the dashboard"}</p>
        {inc.note && <p className="mt-4 whitespace-pre-wrap text-sm text-ink">{inc.note}</p>}
        <ul className="mt-5 divide-y divide-border rounded-lg border border-border">
          {inc.people.map((p) => (
            <li key={p.studentId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
              <Link href={`/safety/child/${p.studentId}`} className="font-medium text-ink hover:underline">{p.child}{p.className ? <span className="font-normal text-muted-foreground"> · {p.className}</span> : null}</Link>
              <span className="flex items-center gap-3 text-xs text-muted-foreground">
                {ROLE_LABEL[p.role]}
                {p.noticeSentAt && <span>parents told</span>}
                {p.callRequestedAt && <span className="flex items-center gap-1 font-medium text-amber-800"><PhoneCall className="size-3.5" aria-hidden /> wants a call</span>}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {inc.status === "open" ? (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby="notices">
            <h2 id="notices" className="mb-1 font-semibold text-ink">Tell the parents</h2>
            <p className="mb-4 text-sm text-muted-foreground">After you&apos;ve looked into it. Each family gets one calm message naming only their own child. Never another child&apos;s name.</p>
            <NoticeForm id={inc.id} kids={inc.people.map((p) => ({ studentId: p.studentId, child: p.child, role: p.role, noticeSentAt: p.noticeSentAt, preview: p.role === "witness" ? "" : incidentNotice(tpl[p.role], p.first) }))} />
          </section>
          <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby="close">
            <h2 id="close" className="mb-3 font-semibold text-ink">Close the incident</h2>
            <CloseIncidentForm id={inc.id} />
          </section>
        </div>
      ) : (
        <div className="surface mt-6 rounded-xl p-6 shadow-sm">
          <h2 className="font-semibold text-ink">Closed {inc.closedAt ? when(inc.closedAt) : ""}</h2>
          <p className="mt-2 whitespace-pre-wrap text-sm text-ink">{inc.outcome}</p>
        </div>
      )}
    </>
  );
}
